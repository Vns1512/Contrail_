// Contrail server: static game + accounts + daily challenge + shared courses
// + realtime rooms (online races / obstacle courses) + the original online CTF.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');
const moderation = require('./moderation');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 45000 });
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Config and small local data store
// ---------------------------------------------------------------------------
const DEV_PASSWORD = String(process.env.DEV_PASSWORD || '1574');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');
let SECRET = process.env.UNLOCK_SECRET;
if (!SECRET) {
  try { SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch (e) {}
  if (!SECRET) {
    SECRET = crypto.randomBytes(32).toString('hex');
    try { fs.writeFileSync(SECRET_FILE, SECRET, { mode: 0o600 }); } catch (e) {}
  }
}
process.on('unhandledRejection', e => console.error('[unhandled]', e && e.message ? e.message : e));
let db = { courses: {}, daily: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch (e) {}
delete db.users; delete db.saves; delete db.scores;
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify({ courses: db.courses, daily: db.daily }), err => {
      if (!err) fs.rename(tmp, DB_FILE, () => {});
    });
  }, 400);
}
process.on('SIGTERM', () => {
  try { fs.writeFileSync(DB_FILE, JSON.stringify({ courses: db.courses, daily: db.daily })); } catch (e) {}
  process.exit(0);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const clamp = (n, lo, hi, fallback = 0) => Number.isFinite(Number(n)) ? Math.max(lo, Math.min(hi, Number(n))) : fallback;
const cleanStr = (s, max) => String(s == null ? '' : s).replace(/[<>&"'`\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
const today = () => new Date().toISOString().slice(0, 10);
const validDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d + 'T00:00:00Z'));
function safeEq(a, b) {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  if (A.length !== B.length) { crypto.timingSafeEqual(A, A); return false; }
  return crypto.timingSafeEqual(A, B);
}
// Story Mode is locked behind the developer password. Entering it gives this device a signed code.
function makeUnlock() {
  const payload = Buffer.from(JSON.stringify({ s: 'story', e: Date.now() + 30 * 864e5 })).toString('base64url');
  return payload + '.' + crypto.createHmac('sha256', SECRET).update('unlock:' + payload).digest('base64url');
}
function readUnlock(tok) {
  try {
    const [payload, sig] = String(tok || '').split('.');
    if (!payload || !sig) return false;
    if (!safeEq(sig, crypto.createHmac('sha256', SECRET).update('unlock:' + payload).digest('base64url'))) return false;
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return p.s === 'story' && p.e > Date.now();
  } catch (e) { return false; }
}

// Brute-force guard (matters most for the short developer password)
const fails = new Map();
function tooMany(key) {
  const f = fails.get(key);
  return !!(f && f.until && f.until > Date.now());
}
function noteFail(key, max = 6, lockMs = 15 * 60 * 1000) {
  const now = Date.now();
  const f = fails.get(key) || { n: 0, first: now, until: 0 };
  if (now - f.first > 10 * 60 * 1000) { f.n = 0; f.first = now; }
  f.n++;
  if (f.n >= max) { f.until = now + lockMs; f.n = 0; f.first = now; }
  fails.set(key, f);
}
setInterval(() => { const now = Date.now(); for (const [k, f] of fails) if (f.until < now && now - f.first > 600000) fails.delete(k); }, 600000).unref();
const ipOf = req => req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress;

// ---------------------------------------------------------------------------
// Course validation (used for shared courses and the daily challenge)
// ---------------------------------------------------------------------------
function cleanCourse(c, kindHint) {
  if (!c || typeof c !== 'object') return null;
  const P = v => clamp(v, -30000, 30000, 0);
  const out = {
    v: 1,
    kind: ['race', 'obstacle', 'daily'].includes(c.kind) ? c.kind : (kindHint || 'obstacle'),
    name: cleanStr(c.name || c.title, 40) || 'Untitled',
    desc: cleanStr(c.desc, 240),
    sky: ['day', 'sunset', 'night'].includes(c.sky) ? c.sky : 'day',
    laps: clamp(c.laps, 1, 9, 1) | 0,
    loop: !!c.loop,
    start: c.start && typeof c.start === 'object'
      ? { x: P(c.start.x), y: P(c.start.y), a: clamp(c.start.a, -7, 7, 0), alt: clamp(c.start.alt, 20, 2400, 360) }
      : null,
    gates: [], pylons: [], walls: [], targets: [],
    goal: {}
  };
  const arr = (a, n) => Array.isArray(a) ? a.slice(0, n) : [];
  out.gates = arr(c.gates, 64).map(g => ({ x: P(g.x), y: P(g.y), alt: clamp(g.alt, 20, 2400, 360), rad: clamp(g.rad, 70, 320, 165), boost: !!g.boost }));
  out.pylons = arr(c.pylons, 80).map(p => ({ x: P(p.x), y: P(p.y), r: clamp(p.r, 20, 260, 60), h: clamp(p.h, 60, 2400, 520) }));
  out.walls = arr(c.walls, 40).map(w => ({ x1: P(w.x1), y1: P(w.y1), x2: P(w.x2), y2: P(w.y2), h: clamp(w.h, 60, 2400, 420) }));
  out.targets = arr(c.targets, 40).map(t => ({ x: P(t.x), y: P(t.y), alt: clamp(t.alt, 20, 2400, 360) }));
  const g = c.goal && typeof c.goal === 'object' ? c.goal : {};
  out.goal = {
    timeLimit: clamp(g.timeLimit, 0, 900, 0),       // 0 = no limit
    maxHits: g.maxHits === -1 || g.maxHits == null ? -1 : clamp(g.maxHits, 0, 99, -1), // -1 = unlimited
    plane: g.plane == null || g.plane === -1 ? -1 : clamp(g.plane, 0, 2, -1) | 0,
    text: cleanStr(g.text, 200)
  };
  if ([out.name, out.desc, out.goal.text].some(moderation.isUnsuitableText)) out.blocked = true;
  if (out.gates.length < 2 && out.targets.length < 1) return null;
  return out;
}

// ---------------------------------------------------------------------------
// HTTP: static + JSON API
// ---------------------------------------------------------------------------
app.use(express.json({ limit: '300kb' }));
// Only the game page is public. (server.js and ./data are never served.)
const INDEX = path.join(__dirname, 'index.html');
const LEGAL = path.join(__dirname, 'legal.html');
app.get(['/', '/index.html'], (_req, res) => res.sendFile(INDEX));
app.get(['/legal', '/privacy', '/terms', '/cookies', '/community-guidelines'], (_req, res) => res.sendFile(LEGAL));

app.get('/health', (_req, res) => res.json({ ok: true, game: 'Contrail', rooms: rooms.size, rtRooms: rtRooms.size }));

const needUnlock = (req, res, next) => readUnlock(req.headers['x-unlock']) ? next() : res.status(403).json({ error: 'Developer access required. Unlock with the developer password.' });
app.post('/api/dev/unlock', (req, res) => {
  const key = 'unlock:' + ipOf(req);
  if (tooMany(key)) return res.status(429).json({ error: 'Too many wrong passwords. Try again in 15 minutes.' });
  if (!safeEq(String(req.body.devPassword || ''), DEV_PASSWORD)) { noteFail(key, 5); return res.status(403).json({ error: 'Wrong developer password.' }); }
  res.json({ unlock: makeUnlock() });
});
app.get('/api/dev/status', (req, res) => res.json({ unlocked: readUnlock(req.headers['x-unlock']) }));

// ---- Daily challenge -------------------------------------------------------
app.get('/api/daily', (req, res) => {
  const date = validDate(String(req.query.date || '')) ? String(req.query.date) : today();
  const rec = db.daily[date];
  const out = { date, today: today(), challenge: rec ? rec.challenge : null, setBy: rec ? rec.setBy : null };
  res.json(out);
});
app.post('/api/daily', needUnlock, (req, res) => {
  const date = String(req.body.date || '');
  if (!validDate(date)) return res.status(400).json({ error: 'Bad date.' });
  const t = Date.parse(today() + 'T00:00:00Z'), d = Date.parse(date + 'T00:00:00Z');
  if (d < t - 864e5 || d > t + 90 * 864e5) return res.status(400).json({ error: 'Pick a date between yesterday and 90 days ahead.' });
  const ch = cleanCourse(Object.assign({}, req.body.challenge, { kind: 'daily' }), 'daily');
  if (!ch) return res.status(400).json({ error: 'The challenge needs at least 2 gates or 1 target.' });
  if (ch.blocked) return res.status(400).json({ error: 'The title or instructions are not allowed. Keep them friendly and free of personal details.' });
  delete ch.blocked;
  const existed = !!db.daily[date];
  db.daily[date] = { challenge: ch, setBy: 'Developer', at: Date.now() };
  saveDb();
  res.json({ ok: true, date, reset: existed });
});
app.delete('/api/daily', needUnlock, (req, res) => {
  const date = String(req.query.date || '');
  if (!validDate(date)) return res.status(400).json({ error: 'Bad date.' });
  delete db.daily[date]; saveDb();
  res.json({ ok: true });
});
app.get('/api/daily/upcoming', needUnlock, (_req, res) => {
  const t = today();
  res.json({ list: Object.entries(db.daily).filter(([d]) => d >= t).sort().map(([d, r]) => ({ date: d, name: r.challenge.name, setBy: r.setBy })) });
});

// ---- Shared courses --------------------------------------------------------
function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join(''); } while (db.courses[c]);
  return c;
}
const courseMeta = c => ({ code: c.code, name: c.name, kind: c.kind, author: c.author, created: c.created, plays: c.plays || 0, gates: c.data.gates.length, hasTargets: c.data.targets.length > 0 });
app.get('/api/courses', (req, res) => {
  const kind = String(req.query.kind || '');
  const q = cleanStr(req.query.q, 30).toLowerCase();
  let list = Object.values(db.courses);
  list = list.filter(c => c.public);
  if (kind) list = list.filter(c => c.kind === kind);
  if (q) list = list.filter(c => c.name.toLowerCase().includes(q) || c.author.toLowerCase().includes(q));
  list.sort((a, b) => b.created - a.created);
  res.json({ courses: list.slice(0, 40).map(courseMeta) });
});
app.get('/api/courses/:code', (req, res) => {
  const c = db.courses[String(req.params.code).toUpperCase()];
  if (!c) return res.status(404).json({ error: 'Course not found.' });
  c.plays = (c.plays || 0) + 1; saveDb();
  res.json({ course: Object.assign({}, courseMeta(c), { data: c.data }) });
});
app.post('/api/courses', (req, res) => {
  const data = cleanCourse(req.body.data, req.body.kind);
  if (!data) return res.status(400).json({ error: 'A course needs at least 2 gates (or a target).' });
  if (data.blocked) return res.status(400).json({ error: 'The course name or description is not allowed. Please keep it friendly and free of personal details.' });
  delete data.blocked;
  if (data.kind === 'daily') data.kind = 'obstacle';
  let rec = req.body.code ? db.courses[String(req.body.code).toUpperCase()] : null;
  if (rec && !readUnlock(req.headers['x-unlock'])) return res.status(403).json({ error: 'Developer unlock required to edit an existing shared course.' });
  if (!rec) {
    const code = newCode();
    rec = db.courses[code] = { code, created: Date.now(), plays: 0, author: moderation.safeName(cleanStr(req.body.author, 16), '') || 'Pilot' };
  }
  rec.name = data.name; rec.kind = data.kind; rec.data = data; rec.public = req.body.public !== false;
  saveDb();
  res.json({ ok: true, code: rec.code });
});
app.delete('/api/courses/:code', needUnlock, (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const c = db.courses[code];
  if (!c) return res.status(404).json({ error: 'Course not found.' });
  delete db.courses[code]; saveDb();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Realtime rooms for online races / obstacle courses  (socket events "rt:*")
// ---------------------------------------------------------------------------
const rtRooms = new Map();
const RT_MAX = 8;
function rtCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do { c = Array.from({ length: 5 }, () => chars[crypto.randomInt(chars.length)]).join(''); } while (rtRooms.has(c) || rooms.has(c));
  return c;
}
const rtList = room => [...room.players.values()];
function rtLobby(room) {
  const players = rtList(room).map(p => ({ id: p.id, name: p.name, plane: p.plane, dev: p.dev }));
  for (const p of rtList(room)) io.to(p.id).emit('rt:lobby', {
    code: room.code, status: room.status, isHost: room.host === p.id, you: p.id,
    players, max: RT_MAX, laps: room.laps, ai: room.ai, diff: room.diff,
    course: { name: room.course.name, kind: room.course.kind, gates: room.course.gates.length }
  });
}
function rtRemove(socket) {
  const code = socket.data.rt;
  if (!code) return;
  socket.data.rt = null;
  socket.leave('rt:' + code);
  const room = rtRooms.get(code);
  if (!room) return;
  room.players.delete(socket.id);
  if (!room.players.size) { rtRooms.delete(code); return; }
  if (room.host === socket.id) room.host = rtList(room)[0].id;
  io.to('rt:' + code).emit('rt:left', { id: socket.id });
  rtLobby(room);
}
function rtJoin(socket, room, data) {
  if (room.status !== 'lobby') return socket.emit('rt:error', { message: 'That race has already started.' });
  if (room.players.size >= RT_MAX) return socket.emit('rt:error', { message: 'That room is full (8 pilots).' });
  const name = moderation.safeName(cleanStr(data && data.name, 16), '') || 'Pilot ' + (room.players.size + 1);
  room.players.set(socket.id, { id: socket.id, name, dev: false, plane: clamp(data && data.plane, 0, 2, 0) | 0, s: null, fin: null, slot: 0 });
  socket.data.rt = room.code;
  socket.join('rt:' + room.code);
  rtLobby(room);
}
io.on('connection', socket => {
  socket.on('rt:create', data => {
    rtRemove(socket);
    const course = cleanCourse(data && data.course, 'race');
    if (!course) return socket.emit('rt:error', { message: 'That course is not valid.' });
    if (course.blocked) return socket.emit('rt:error', { message: 'That course name or description is not allowed.' });
    delete course.blocked;
    const code = rtCode();
    const room = { code, host: socket.id, status: 'lobby', course, laps: clamp(data.laps, 1, 9, course.laps) | 0, ai: clamp(data.ai, 0, 5, 0) | 0, diff: clamp(data.diff, 0, 2, 1) | 0, players: new Map(), startAt: 0 };
    rtRooms.set(code, room);
    rtJoin(socket, room, data);
  });
  socket.on('rt:join', data => {
    rtRemove(socket);
    const code = String(data && data.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const room = rtRooms.get(code);
    if (!room) return socket.emit('rt:error', { message: 'Room not found. Check the code and try again.' });
    rtJoin(socket, room, data);
  });
  socket.on('rt:settings', data => {
    const room = rtRooms.get(socket.data.rt);
    if (!room || room.host !== socket.id || room.status !== 'lobby') return;
    room.laps = clamp(data && data.laps, 1, 9, room.laps) | 0;
    room.ai = clamp(data && data.ai, 0, 5, room.ai) | 0;
    room.diff = clamp(data && data.diff, 0, 2, room.diff) | 0;
    rtLobby(room);
  });
  socket.on('rt:start', () => {
    const room = rtRooms.get(socket.data.rt);
    if (!room || room.host !== socket.id) return;
    if (room.status !== 'lobby') return;
    if (room.players.size < 2 && room.ai < 1) return socket.emit('rt:error', { message: 'Need a friend (or AI pilots) to start.' });
    room.status = 'playing';
    room.startAt = Date.now() + 6500;
    let i = 0;
    const slots = rtList(room).map(p => { p.slot = i++; p.fin = null; p.s = null; return { id: p.id, name: p.name, plane: p.plane, slot: p.slot, dev: p.dev }; });
    for (const p of rtList(room)) io.to(p.id).emit('rt:go', { course: room.course, laps: room.laps, ai: room.ai, diff: room.diff, slots, you: p.id, startIn: 6500, humans: slots.length });
  });
  socket.on('rt:s', d => {
    const room = rtRooms.get(socket.data.rt);
    const p = room && room.players.get(socket.id);
    if (!p || room.status !== 'playing' || !d) return;
    p.s = [clamp(d.x, -40000, 40000), clamp(d.y, -40000, 40000), clamp(d.a, -50, 50), clamp(d.v, 0, 3000), clamp(d.alt, 0, 3000), clamp(d.next, 0, 99) | 0, clamp(d.lap, 0, 99) | 0, d.ab ? 1 : 0, clamp(d.hits, 0, 999) | 0];
  });
  socket.on('rt:fin', d => {
    const room = rtRooms.get(socket.data.rt);
    const p = room && room.players.get(socket.id);
    if (!p || room.status !== 'playing' || p.fin != null) return;
    p.fin = clamp(d && d.time, 0.5, 5000, 999);
    io.to('rt:' + room.code).emit('rt:fin', { id: p.id, name: p.name, time: p.fin });
    const left = rtList(room).filter(q => q.fin == null);
    if (!left.length) rtEnd(room);
    else if (!room.endTimer) room.endTimer = setTimeout(() => rtEnd(room), 45000);
  });
  socket.on('rt:rematch', () => {
    const room = rtRooms.get(socket.data.rt);
    if (!room || room.host !== socket.id || room.status === 'lobby') return;
    clearTimeout(room.endTimer); room.endTimer = null;
    room.status = 'lobby';
    for (const p of rtList(room)) { p.fin = null; p.s = null; }
    rtLobby(room);
  });
  socket.on('rt:leave', () => rtRemove(socket));
  socket.on('disconnect', () => rtRemove(socket));
});
function rtEnd(room) {
  clearTimeout(room.endTimer); room.endTimer = null;
  if (room.status !== 'playing') return;
  room.status = 'done';
  const results = rtList(room).map(p => ({ id: p.id, name: p.name, time: p.fin })).sort((a, b) => (a.time == null) - (b.time == null) || a.time - b.time);
  io.to('rt:' + room.code).emit('rt:results', { results });
}
setInterval(() => {
  for (const room of rtRooms.values()) {
    if (room.status !== 'playing') continue;
    const arr = [];
    for (const p of rtList(room)) if (p.s) arr.push([p.id].concat(p.s, [p.fin == null ? -1 : p.fin]));
    if (arr.length) io.to('rt:' + room.code).emit('rt:p', arr);
  }
}, 66);

// ---------------------------------------------------------------------------
// Online Capture the Flag (unchanged gameplay)
// ---------------------------------------------------------------------------
const BASES = {
  blue: { x: -7200, y: -400, a: 0.35 },
  red:  { x: 7600, y: 4900, a: -2.8 }
};
const rooms = new Map();
const MAX_PLAYERS = 8;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do { code = Array.from({length:6}, () => chars[Math.floor(Math.random()*chars.length)]).join(''); } while (rooms.has(code));
  return code;
}
function getRoom(socket) { return socket.data.roomCode && rooms.get(socket.data.roomCode); }
function roomPlayers(room) { return [...room.players.values()]; }
function spawnFor(room, team) {
  const base = BASES[team];
  const count = roomPlayers(room).filter(p => p.team === team).length;
  const offset = (count % 5 - 2) * 150;
  return { x: base.x - Math.sin(base.a) * offset, y: base.y + Math.cos(base.a) * offset, a: base.a };
}
function resetFlag(room, team) {
  room.flags[team] = { x: BASES[team].x, y: BASES[team].y, carrier: null, dropped: false, dropAt: 0 };
}
function dropCarriedFlag(room, player) {
  for (const team of ['blue', 'red']) if (room.flags[team].carrier === player.id) {
    room.flags[team] = { x: player.x, y: player.y, carrier: null, dropped: true, dropAt: Date.now() + 18000 };
  }
}
function roomSummary(room, forId) {
  return {
    code: room.code, status: room.status, host: room.host,
    isHost: room.host === forId,
    players: roomPlayers(room).map(p => ({ id:p.id, name:p.name, team:p.team, plane:p.plane })),
    maxPlayers: MAX_PLAYERS
  };
}
function sendLobby(room) {
  for (const p of roomPlayers(room)) io.to(p.id).emit('ctf:lobby', roomSummary(room, p.id));
}
function resetMatch(room) {
  room.score = { blue:0, red:0 }; room.winner = null;
  resetFlag(room, 'blue'); resetFlag(room, 'red');
  for (const p of roomPlayers(room)) {
    const s = spawnFor(room, p.team);
    Object.assign(p, { x:s.x, y:s.y, a:s.a, v:650, alt:650, hp:100, ab:false, lastFire:0, cooldown:Date.now()+2000, respawn:false, respawnUntil:0 });
  }
}
function publicState(room, forId) {
  const me = room.players.get(forId);
  return {
    players: roomPlayers(room).map(p => ({ id:p.id, team:p.team, name:p.name, x:p.x, y:p.y, a:p.a, v:p.v, alt:p.alt, hp:p.hp, plane:p.plane, ab:p.ab })),
    flags: JSON.parse(JSON.stringify(room.flags)), score: { ...room.score }, winner:room.winner,
    you: me ? { hp:me.hp, x:me.x, y:me.y, a:me.a, respawn:me.respawn } : null
  };
}
function broadcast(room) {
  for (const p of roomPlayers(room)) io.to(p.id).emit('ctf:state', publicState(room, p.id));
}
function message(room, text) { for (const p of roomPlayers(room)) io.to(p.id).emit('ctf:message', {text}); }
function respawn(room, player) {
  if (!room.players.has(player.id)) return;
  dropCarriedFlag(room, player);
  const s = spawnFor(room, player.team);
  Object.assign(player, { x:s.x, y:s.y, a:s.a, alt:650, v:650, hp:100, respawn:true, respawnUntil:Date.now()+700, cooldown:Date.now()+3000 });
}
function updateRoom(room) {
  if (room.status !== 'playing' || room.winner) return;
  for (const team of ['blue','red']) {
    const carrier = room.flags[team].carrier && room.players.get(room.flags[team].carrier);
    if (carrier) { room.flags[team].x=carrier.x; room.flags[team].y=carrier.y; }
  }
  for (const p of roomPlayers(room)) {
    if (p.hp <= 0 || Date.now() < p.respawnUntil) continue;
    const enemy = p.team === 'blue' ? 'red' : 'blue';
    const enemyFlag = room.flags[enemy];
    if (!enemyFlag.carrier && dist(p, enemyFlag) < 230) {
      enemyFlag.carrier=p.id; enemyFlag.dropped=false; enemyFlag.dropAt=0;
      message(room, p.name + ' picked up the ' + enemy.toUpperCase() + ' flag!');
    }
    const ownFlag=room.flags[p.team];
    if (ownFlag.dropped && !ownFlag.carrier && dist(p, ownFlag)<230) {
      resetFlag(room,p.team); message(room,p.team.toUpperCase()+' flag returned to base!');
    }
    if (enemyFlag.carrier===p.id && dist(p,BASES[p.team])<300 && !ownFlag.carrier && !ownFlag.dropped) {
      room.score[p.team]++; resetFlag(room,enemy);
      message(room,p.team.toUpperCase()+' TEAM SCORED!');
      if (room.score[p.team]>=3) { room.winner=p.team; message(room,p.team.toUpperCase()+' TEAM WINS!'); }
    }
  }
  for (const team of ['blue','red']) {
    const f=room.flags[team];
    if (f.dropped && f.dropAt && Date.now()>f.dropAt) resetFlag(room,team);
  }
}
function removePlayer(socket) {
  const code=socket.data.roomCode; if (!code) return;
  const room=rooms.get(code); socket.data.roomCode=null;
  if (!room) return;
  const p=room.players.get(socket.id);
  if (p) dropCarriedFlag(room,p);
  room.players.delete(socket.id);
  if (!room.players.size) { rooms.delete(code); return; }
  if (room.host===socket.id) room.host=roomPlayers(room)[0].id;
  if (room.status==='lobby') sendLobby(room);
  else { message(room,(p?.name||'A pilot')+' left the room.'); broadcast(room); }
}
function joinRoom(socket, room, data) {
  if (room.status!=='lobby') return socket.emit('ctf:error',{message:'That match has already started.'});
  if (room.players.size>=MAX_PLAYERS) return socket.emit('ctf:error',{message:'That room is full (8 pilots maximum).'});
  const counts={blue:0,red:0}; for(const p of roomPlayers(room)) counts[p.team]++;
  const team=counts.blue<=counts.red?'blue':'red';
  const name=moderation.safeName(String(data?.name||'').trim().slice(0,16), '') || ('Pilot '+(room.players.size+1));
  room.players.set(socket.id,{id:socket.id,team,name,plane:clamp(data?.plane,0,2,0),x:0,y:0,a:0,v:650,alt:650,hp:100,ab:false,lastFire:0,cooldown:0,respawn:false,respawnUntil:0});
  socket.data.roomCode=room.code;
  socket.join(room.code);
  sendLobby(room);
}

io.on('connection', socket => {
  socket.on('ctf:create', data => {
    removePlayer(socket);
    const code=makeCode();
    const room={code,host:socket.id,status:'lobby',players:new Map(),score:{blue:0,red:0},flags:{},winner:null};
    rooms.set(code,room);
    joinRoom(socket,room,data);
  });
  socket.on('ctf:joinRoom', data => {
    removePlayer(socket);
    const code=String(data?.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6);
    const room=rooms.get(code);
    if(!room) return socket.emit('ctf:error',{message:'Room not found. Check the code and try again.'});
    joinRoom(socket,room,data);
  });
  socket.on('ctf:start', () => {
    const room=getRoom(socket); if(!room) return;
    if(room.host!==socket.id) return socket.emit('ctf:error',{message:'Only the room host can start the match.'});
    if(room.players.size<2) return socket.emit('ctf:error',{message:'You need at least 2 players to start.'});
    room.status='playing'; resetMatch(room);
    for(const p of roomPlayers(room)) io.to(p.id).emit('ctf:gameStarted',{id:p.id,team:p.team,spawn:{x:p.x,y:p.y,a:p.a},roomCode:room.code});
    message(room,'MATCH STARTED · FIRST TEAM TO 3 FLAGS WINS');
    broadcast(room);
  });
  socket.on('ctf:update', data => {
    const room=getRoom(socket); const p=room?.players.get(socket.id);
    if(!p || room.status!=='playing' || p.hp<=0) return;
    p.x=clamp(data.x,-25000,25000,p.x); p.y=clamp(data.y,-25000,25000,p.y);
    p.a=clamp(data.a,-Math.PI*4,Math.PI*4,p.a); p.v=clamp(data.v,0,2200,p.v); p.alt=clamp(data.alt,0,3000,p.alt);
    p.plane=clamp(data.plane,0,2,p.plane); p.ab=!!data.ab; p.respawn=false;
    updateRoom(room);
  });
  socket.on('ctf:fire', () => {
    const room=getRoom(socket); const p=room?.players.get(socket.id);
    if(!p || room.status!=='playing' || p.hp<=0 || Date.now()<p.cooldown || Date.now()-p.lastFire<180) return;
    p.lastFire=Date.now(); const range=1050;
    for(const target of roomPlayers(room)) {
      if(target.id===p.id || target.team===p.team || target.hp<=0) continue;
      const dx=target.x-p.x,dy=target.y-p.y;
      const along=dx*Math.cos(p.a)+dy*Math.sin(p.a);
      const side=Math.abs(-dx*Math.sin(p.a)+dy*Math.cos(p.a));
      if(along>0 && along<range && side<95 && Math.abs(target.alt-p.alt)<190) {
        target.hp-=25; io.to(target.id).emit('ctf:hit',{target:target.id,by:p.id});
        if(target.hp<=0) { dropCarriedFlag(room,target); message(room,target.name+' was shot down!'); setTimeout(()=>{const cur=room.players.get(target.id);if(cur&&cur.hp<=0)respawn(room,cur);},1200); }
        break;
      }
    }
  });
  socket.on('ctf:crash',()=>{
    const room=getRoom(socket);const p=room?.players.get(socket.id);
    if(!p||room.status!=='playing'||p.hp<=0)return;
    p.hp=0;dropCarriedFlag(room,p);message(room,p.name+' crashed!');
    setTimeout(()=>{const cur=room.players.get(socket.id);if(cur&&cur.hp<=0)respawn(room,cur);},1200);
  });
  socket.on('ctf:leave',()=>removePlayer(socket));
  socket.on('disconnect',()=>removePlayer(socket));
});
setInterval(()=>{for(const room of rooms.values()){updateRoom(room);if(room.status==='playing')broadcast(room);}},50);
server.listen(PORT, () => {
  console.log(`Contrail listening on ${PORT} (local course and daily challenge data: ${DATA_DIR})`);
});
