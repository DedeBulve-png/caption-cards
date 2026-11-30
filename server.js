// Emotikonai: serveris be priklausomybių (tik įtaisytieji Node.js moduliai).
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
    // Kaladė tuščia: išmestų kortų krūva (be pačių parašytų kortų) permaišoma atgal.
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
  const subCount = Object.keys(r.subs).length;
  return {
    code: r.code, phase: r.phase, round: r.round + 1, hostId: r.hostId, judgeId: r.judgeId, myId: pid,
    players: r.players.map(p => ({ id: p.id, name: p.name, score: p.score, done: !!r.subs[p.id] })),
    deckCount: r.deck.length, discardCount: r.discard.length,
    subCount, faceDown: subCount - r.revealed.length,
    answers: r.revealed.map(id => r.subs[id].text),
    discard: r.discard.slice(-150).reverse(),
    hand: me ? me.hand : [],
    mySub: me && r.subs[pid] ? r.subs[pid].text : null,
    result: r.phase === 'result' ? r.result : null
  };
}
function broadcast(r) {
  r.touched = Date.now();
  for (const p of r.players) {
    if (p.conn) p.conn.write('data: ' + JSON.stringify(view(r, p.id)) + '\n\n');
  }
}
function startRound(r) {
  r.judgeId = r.players[r.round % r.players.length].id;
  r.subs = {}; r.revealed = []; r.result = null; r.phase = 'play';
}

function handle(body) {
  const { action, room, pid } = body;
  if (action === 'create') {
    const name = (body.name || '').trim();
    if (!name) return { error: 'Įrašyk savo vardą' };
    const custom = (body.cards || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const cards = custom.length >= 10 ? custom : loadCards();
    const r = { code: newCode(), phase: 'lobby', round: 0, players: [], subs: {}, revealed: [], result: null,
      deck: shuffle(cards.slice()), discard: [], touched: Date.now() };
    const p = addPlayer(r, name);
    r.hostId = p.id;
    rooms[r.code] = r;
    return { room: r.code, pid: p.id };
  }
  const r = rooms[(room || '').toUpperCase()];
  if (!r) return { error: 'Kambarys nerastas' };
  if (action === 'join') {
    const name = (body.name || '').trim();
    if (!name) return { error: 'Įrašyk savo vardą' };
    if (r.players.length >= 12) return { error: 'Kambarys pilnas' };
    const p = addPlayer(r, name);
    broadcast(r);
    return { room: r.code, pid: p.id };
  }
  const me = r.players.find(p => p.id === pid);
  if (!me) return { error: 'Nežinomas žaidėjas' };
  if (action === 'start' && pid === r.hostId && r.phase === 'lobby') {
    if (r.players.length < 3) return { error: 'Reikia bent 3 žaidėjų' };
    startRound(r);
  } else if (action === 'draw') {
    if (me.hand.length >= HAND_SIZE) return { error: 'Rankoje jau yra 7 kortos' };
    const c = draw(r);
    if (c) me.hand.push(c); else return { error: 'Kortų nebeliko' };
  } else if (action === 'submit' && r.phase === 'play' && pid !== r.judgeId && !r.subs[pid]) {
    let text, free = false;
    if (Number.isInteger(body.card) && me.hand[body.card] !== undefined) {
      text = me.hand.splice(body.card, 1)[0];
    } else {
      text = String(body.text || '').trim().slice(0, 200);
      free = true;
    }
    if (!text) return { error: 'Pirmiausia ką nors parašyk' };
    r.subs[pid] = { text, free };
  } else if (action === 'reveal' && r.phase === 'play' && pid === r.judgeId) {
    // Atverčiama atsitiktinė neatversta korta, kad nebūtų aišku, kas ją pateikė.
    const hidden = Object.keys(r.subs).filter(id => !r.revealed.includes(id));
    if (!hidden.length) return { error: 'Neatverstų kortų nėra' };
    r.revealed.push(hidden[Math.floor(Math.random() * hidden.length)]);
  } else if (action === 'pick' && r.phase === 'play' && pid === r.judgeId) {
    const total = Object.keys(r.subs).length;
    if (!r.revealed.length || r.revealed.length < total) return { error: 'Pirmiausia atverk visas kortas' };
    const winId = r.revealed[body.index];
    if (!winId) return { error: 'Neteisingas pasirinkimas' };
    const w = r.players.find(p => p.id === winId);
    w.score++;
    const all = r.revealed.map(id => ({ name: r.players.find(p => p.id === id).name, text: r.subs[id].text, win: id === winId }));
    r.revealed.forEach(id => r.discard.push({ text: r.subs[id].text, free: !!r.subs[id].free, win: id === winId, by: r.players.find(p => p.id === id).name }));
    r.result = { winner: w.name, text: r.subs[winId].text, all };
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
      try { out = handle(JSON.parse(data)); } catch (e) { out = { error: 'Netinkama užklausa' }; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
    return;
  }
  res.writeHead(404); res.end();
}).listen(PORT, () => console.log('Žaidimas veikia, prievadas ' + PORT));

// Palaiko ryšį gyvą ir išvalo senus kambarius.
setInterval(() => {
  for (const code in rooms) {
    const r = rooms[code];
    if (Date.now() - r.touched > 6 * 3600 * 1000) { delete rooms[code]; continue; }
    for (const p of r.players) if (p.conn) p.conn.write(': ping\n\n');
  }
}, 25000);
