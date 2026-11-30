// Video caption party game server. No dependencies: only Node.js built-ins.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const HAND_SIZE = 7;
const rooms = {};

function loadCards() {
  const file = path.join(__dirname, 'cards.txt');
  return fs.readFileSync(file, 'utf8').split(/\r?\n/)
    .map(s => s.trim()).filter(s => s && !s.startsWith('#'));
}
const shuffle = a => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const rid = () => Math.random().toString(36).slice(2, 10);
function newCode() {
  let c;
  do {
    c = Array.from({ length: 4 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 24)]).join('');
  } while (rooms[c]);
  return c;
}
function draw(r) {
  if (!r.deck.length) {
    // Deck is empty: shuffle the discard pile (except freehand captions) back in.
    r.deck = shuffle(r.discard.filter(c => !c.free).map(c => c.text));
    r.discard = r.discard.filter(c => c.free);
  }
  return r.deck.pop() || null;
}
function addPlayer(r, name) {
  const p = { id: rid(), name: name.slice(0, 20), score: 0, hand: [], conn: null };
  r.players.push(p);
  return p;
}
function view(r, pid) {
  const me = r.players.find(p => p.id === pid);
  return {
    code: r.code, phase: r.phase, round: r.round + 1, hostId: r.hostId, judgeId: r.judgeId, myId: pid,
    players: r.players.map(p => ({ id: p.id, name: p.name, score: p.score, done: !!r.subs[p.id] })),
    deckCount: r.deck.length, discardCount: r.discard.length, subCount: Object.keys(r.subs).length,
    discard: r.discard.slice(-150).reverse(),
    hand: me ? me.hand : [],
    mySub: me && r.subs[pid] ? r.subs[pid].text : null,
    answers: r.phase === 'judge' ? r.answers.map(a => a.text) : null,
    result: r.phase === 'result' ? r.result : null
  };
}
function broadcast(r) {
  r.touched = Date.now();
  for (const p of r.players) {
    if (p.conn) p.conn.write('data: ' + JSON.stringify(view(r, p.id)) + '\n\n');
  }
}
function toJudge(r) {
  r.phase = 'judge';
  r.answers = shuffle(Object.entries(r.subs).map(([pid, s]) => ({ pid, text: s.text, free: s.free })));
}
function startRound(r) {
  r.judgeId = r.players[r.round % r.players.length].id;
  r.subs = {}; r.answers = []; r.result = null; r.phase = 'play';
}

function handle(body) {
  const { action, room, pid } = body;
  if (action === 'create') {
    const name = (body.name || '').trim();
    if (!name) return { error: 'Enter your name' };
    const custom = (body.cards || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const cards = custom.length >= 10 ? custom : loadCards();
    const r = { code: newCode(), phase: 'lobby', round: 0, players: [], subs: {}, answers: [], result: null,
      deck: shuffle(cards.slice()), discard: [], touched: Date.now() };
    const p = addPlayer(r, name);
    r.hostId = p.id;
    rooms[r.code] = r;
    return { room: r.code, pid: p.id };
  }
  const r = rooms[(room || '').toUpperCase()];
  if (!r) return { error: 'Room not found' };
  if (action === 'join') {
    const name = (body.name || '').trim();
    if (!name) return { error: 'Enter your name' };
    if (r.players.length >= 12) return { error: 'Room is full' };
    const p = addPlayer(r, name);
    broadcast(r);
    return { room: r.code, pid: p.id };
  }
  const me = r.players.find(p => p.id === pid);
  if (!me) return { error: 'Unknown player' };
  if (action === 'start' && pid === r.hostId && r.phase === 'lobby') {
    if (r.players.length < 3) return { error: 'Need at least 3 players' };
    startRound(r);
  } else if (action === 'submit' && r.phase === 'play' && pid !== r.judgeId && !r.subs[pid]) {
    let text, free = false;
    if (Number.isInteger(body.card) && me.hand[body.card] !== undefined) {
      text = me.hand.splice(body.card, 1)[0];
    } else {
      text = String(body.text || '').trim().slice(0, 200);
      free = true;
    }
    if (!text) return { error: 'Write something first' };
    r.subs[pid] = { text, free };
  } else if (action === 'draw' && me.hand.length < HAND_SIZE) {
    const c = draw(r);
    if (c) me.hand.push(c); else return { error: 'No cards left to draw' };
  } else if (action === 'drawfull') {
    while (me.hand.length < HAND_SIZE) { const c = draw(r); if (!c) break; me.hand.push(c); }
  } else if (action === 'reveal' && r.phase === 'play' && pid === r.judgeId) {
    if (!Object.keys(r.subs).length) return { error: 'No answers yet' };
    toJudge(r);
  } else if (action === 'pick' && r.phase === 'judge' && pid === r.judgeId) {
    const a = r.answers[body.index];
    if (!a) return { error: 'Invalid pick' };
    const w = r.players.find(p => p.id === a.pid);
    w.score++;
    r.result = { winner: w.name, text: a.text,
      all: r.answers.map(x => ({ name: r.players.find(p => p.id === x.pid).name, text: x.text })) };
    r.answers.forEach(x => r.discard.push({ text: x.text, free: !!x.free, win: x === a, by: r.players.find(p => p.id === x.pid).name }));
    r.phase = 'result';
  } else if (action === 'next' && r.phase === 'result' && (pid === r.judgeId || pid === r.hostId)) {
    r.round++;
    startRound(r);
  }
  broadcast(r);
  return { ok: true };
}

const html = () => fs.readFileSync(path.join(__dirname, 'public', 'index.html'));

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html());
  }
  if (req.method === 'GET' && url.pathname === '/events') {
    const r = rooms[(url.searchParams.get('room') || '').toUpperCase()];
    const p = r && r.players.find(x => x.id === url.searchParams.get('pid'));
    if (!p) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    p.conn = res;
    res.write('data: ' + JSON.stringify(view(r, p.id)) + '\n\n');
    req.on('close', () => { if (p.conn === res) p.conn = null; });
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api') {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 200000) req.destroy(); });
    req.on('end', () => {
      let out;
      try { out = handle(JSON.parse(data)); } catch (e) { out = { error: 'Bad request' }; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log('Game running on port ' + PORT));

// Keep connections alive and clean up old rooms.
setInterval(() => {
  for (const code in rooms) {
    const r = rooms[code];
    if (Date.now() - r.touched > 6 * 3600 * 1000) { delete rooms[code]; continue; }
    for (const p of r.players) if (p.conn) p.conn.write(': ping\n\n');
  }
}, 25000);
