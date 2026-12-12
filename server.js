// Contrail server: static game + accounts + daily challenge + shared courses
// + realtime rooms (online races / obstacle courses) + the original online CTF.
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 45000 });
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
// Developer password: checked ONLY on the server (never sent to the browser).
// Override on your host with the DEV_PASSWORD environment variable.
const DEV_PASSWORD = String(process.env.DEV_PASSWORD || '1574');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, 'db.json');
const SECRET_FILE = path.join(DATA_DIR, 'secret.key');

let SECRET = process.env.SESSION_SECRET;
if (!SECRET) {
  try { SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim(); } catch (e) {}
  if (!SECRET) {
    SECRET = crypto.randomBytes(32).toString('hex');
    try { fs.writeFileSync(SECRET_FILE, SECRET, { mode: 0o600 }); } catch (e) {}
  }
}

// ---------------------------------------------------------------------------
// Tiny JSON database (atomic, debounced writes)
// ---------------------------------------------------------------------------
let db = { users: {}, courses: {}, daily: {}, scores: {} };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch (e) {}
let saveTimer = null;
function saveDb() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => { if (!err) fs.rename(tmp, DB_FILE, () => {}); });
  }, 400);
}
process.on('SIGTERM', () => { try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch (e) {} process.exit(0); });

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
function hashPw(pw, salt) { return crypto.scryptSync(String(pw), salt, 32).toString('hex'); }
function makeToken(user, dev) {
  const payload = Buffer.from(JSON.stringify({ u: user, d: dev ? 1 : 0, e: Date.now() + 30 * 864e5 })).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function readToken(tok) {
  try {
    const [payload, sig] = String(tok || '').split('.');
    if (!payload || !sig) return null;
    const want = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
    if (!safeEq(sig, want)) return null;
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!p.u || p.e < Date.now()) return null;
    const rec = db.users[p.u];
    if (!rec) return null;
    return { name: p.u, isDev: !!rec.isDev, dev: !!(p.d && rec.isDev) };
  } catch (e) { return null; }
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
  if (out.gates.length < 2 && out.targets.length < 1) return null;
  return out;
}

// ---------------------------------------------------------------------------
// HTTP: static + JSON API
// ---------------------------------------------------------------------------
app.use(express.json({ limit: '200kb' }));
// Only the game page is public. (server.js and ./data are never served.)
const INDEX = path.join(__dirname, 'index.html');
const LEGAL = path.join(__dirname, 'legal.html');
app.get(['/', '/index.html'], (_req, res) => res.sendFile(INDEX));
app.get(['/legal', '/privacy', '/terms', '/cookies', '/community-guidelines'], (_req, res) => res.sendFile(LEGAL));

app.get('/health', (_req, res) => res.json({ ok: true, game: 'Contrail', rooms: rooms.size, rtRooms: rtRooms.size, users: Object.keys(db.users).length }));

function auth(req, _res, next) {
  const h = req.headers.authorization || '';
  req.user = readToken(h.startsWith('Bearer ') ? h.slice(7) : '');
  next();
}
const needUser = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Please log in first.' });
const needDev = (req, res, next) => (req.user && req.user.dev) ? next() : res.status(403).json({ error: 'Developer access required. Log in with a developer account and the developer password.' });
app.use('/api', auth);

function publicUser(u, tokenInfo) {
  const rec = db.users[u];
  return { username: u, isDev: !!rec.isDev, dev: !!(tokenInfo && tokenInfo.dev), xp: rec.xp || 0, streak: rec.streak || 0, bestStreak: rec.bestStreak || 0, lastDaily: rec.lastDaily || null };
}

app.post('/api/signup', (req, res) => {
  const ip = ipOf(req);
  if (tooMany('ip:' + ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const wantsDev = !!req.body.developer;
  if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) return res.status(400).json({ error: 'Username must be 3-16 letters, numbers or underscores.' });
  if (password.length < 4 || password.length > 64) return res.status(400).json({ error: 'Password must be at least 4 characters.' });
  if (db.users[username] || Object.keys(db.users).some(n => n.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: 'That username is taken.' });
  let dev = false;
  if (wantsDev) {
    if (!safeEq(String(req.body.devPassword || ''), DEV_PASSWORD)) { noteFail('ip:' + ip); noteFail('dev:' + ip, 5); return res.status(403).json({ error: 'Wrong developer password.' }); }
    dev = true;
  }
  const salt = crypto.randomBytes(16).toString('hex');
  db.users[username] = { salt, hash: hashPw(password, salt), isDev: dev, created: Date.now(), xp: 0, streak: 0, bestStreak: 0, lastDaily: null };
  saveDb();
  const token = makeToken(username, dev);
  res.json({ token, user: publicUser(username, { dev }) });
});

app.post('/api/login', (req, res) => {
  const ip = ipOf(req);
  const username = String(req.body.username || '').trim();
  const rec = Object.entries(db.users).find(([n]) => n.toLowerCase() === username.toLowerCase());
  const key = 'login:' + ip + ':' + username.toLowerCase();
  if (tooMany(key) || tooMany('ip:' + ip)) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  if (!rec) { noteFail(key); noteFail('ip:' + ip, 20); return res.status(401).json({ error: 'Wrong username or password.' }); }
  const [name, u] = rec;
  const ok = safeEq(hashPw(String(req.body.password || ''), u.salt), u.hash);
  if (!ok) { noteFail(key); noteFail('ip:' + ip, 20); return res.status(401).json({ error: 'Wrong username or password.' }); }
  let dev = false, devLocked = false;
  if (u.isDev) {
    const dkey = 'dev:' + ip + ':' + name.toLowerCase();
    const given = req.body.devPassword;
    if (given != null && String(given) !== '') {
      if (tooMany(dkey)) return res.status(429).json({ error: 'Too many wrong developer passwords. Try again in 15 minutes.' });
      if (safeEq(String(given), DEV_PASSWORD)) dev = true;
      else { noteFail(dkey, 5); return res.status(403).json({ error: 'Wrong developer password.' }); }
    } else devLocked = true;
  }
  res.json({ token: makeToken(name, dev), user: publicUser(name, { dev }), devLocked });
});

app.get('/api/me', needUser, (req, res) => res.json({ user: publicUser(req.user.name, req.user) }));

// ---- Daily challenge -------------------------------------------------------
function topScores(key, n = 10) {
  const s = db.scores[key] || {};
  return Object.entries(s).map(([user, v]) => ({ user, score: v.score, time: v.time, hits: v.hits || 0 }))
    .sort((a, b) => a.score - b.score).slice(0, n);
}
app.get('/api/daily', (req, res) => {
  const date = validDate(String(req.query.date || '')) ? String(req.query.date) : today();
  const rec = db.daily[date];
  const out = { date, today: today(), challenge: rec ? rec.challenge : null, setBy: rec ? rec.setBy : null, top: topScores('d:' + date) };
  if (req.user) {
    const mine = (db.scores['d:' + date] || {})[req.user.name];
    out.mine = mine || null;
    out.user = publicUser(req.user.name, req.user);
  }
  res.json(out);
});
app.post('/api/daily', needDev, (req, res) => {
  const date = String(req.body.date || '');
  if (!validDate(date)) return res.status(400).json({ error: 'Bad date.' });
  const t = Date.parse(today() + 'T00:00:00Z'), d = Date.parse(date + 'T00:00:00Z');
  if (d < t - 864e5 || d > t + 90 * 864e5) return res.status(400).json({ error: 'Pick a date between yesterday and 90 days ahead.' });
  const ch = cleanCourse(Object.assign({}, req.body.challenge, { kind: 'daily' }), 'daily');
  if (!ch) return res.status(400).json({ error: 'The challenge needs at least 2 gates or 1 target.' });
  const existed = !!db.daily[date];
  db.daily[date] = { challenge: ch, setBy: req.user.name, at: Date.now() };
  if (existed) delete db.scores['d:' + date]; // new rules => reset that day's board
  saveDb();
  res.json({ ok: true, date, reset: existed });
});
app.delete('/api/daily', needDev, (req, res) => {
  const date = String(req.query.date || '');
  if (!validDate(date)) return res.status(400).json({ error: 'Bad date.' });
  delete db.daily[date]; delete db.scores['d:' + date]; saveDb();
  res.json({ ok: true });
});
app.get('/api/daily/upcoming', needDev, (_req, res) => {
  const t = today();
  res.json({ list: Object.entries(db.daily).filter(([d]) => d >= t).sort().map(([d, r]) => ({ date: d, name: r.challenge.name, setBy: r.setBy })) });
});
app.post('/api/daily/score', needUser, (req, res) => {
  const date = today();
  const score = clamp(req.body.score, 1, 5000, NaN);
  if (!Number.isFinite(score)) return res.status(400).json({ error: 'Bad score.' });
  const key = 'd:' + date;
  const board = db.scores[key] = db.scores[key] || {};
  const prev = board[req.user.name];
  let improved = false;
  if (!prev || score < prev.score) { board[req.user.name] = { score: +score.toFixed(2), time: +clamp(req.body.time, 0, 5000, score).toFixed(2), hits: clamp(req.body.hits, 0, 999, 0) | 0, at: Date.now() }; improved = true; }
  // streak
  const u = db.users[req.user.name];
  if (u.lastDaily !== date) {
    const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    u.streak = u.lastDaily === y ? (u.streak || 0) + 1 : 1;
    u.bestStreak = Math.max(u.bestStreak || 0, u.streak);
    u.lastDaily = date;
    u.xp = (u.xp || 0) + 100;
  }
  saveDb();
  const top = topScores(key, 10);
  const all = Object.entries(board).sort((a, b) => a[1].score - b[1].score).map(e => e[0]);
  res.json({ ok: true, improved, rank: all.indexOf(req.user.name) + 1, of: all.length, top, user: publicUser(req.user.name, req.user) });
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
  if (req.query.mine) {
    if (!req.user) return res.status(401).json({ error: 'Please log in first.' });
    list = list.filter(c => c.author === req.user.name);
  } else list = list.filter(c => c.public);
  if (kind) list = list.filter(c => c.kind === kind);
  if (q) list = list.filter(c => c.name.toLowerCase().includes(q) || c.author.toLowerCase().includes(q));
  list.sort((a, b) => b.created - a.created);
  res.json({ courses: list.slice(0, 40).map(courseMeta) });
});
app.get('/api/courses/:code', (req, res) => {
  const c = db.courses[String(req.params.code).toUpperCase()];
  if (!c) return res.status(404).json({ error: 'Course not found.' });
  c.plays = (c.plays || 0) + 1; saveDb();
  res.json({ course: Object.assign({}, courseMeta(c), { data: c.data }), top: topScores('c:' + c.code, 5) });
});
app.post('/api/courses', needUser, (req, res) => {
  const data = cleanCourse(req.body.data, req.body.kind);
  if (!data) return res.status(400).json({ error: 'A course needs at least 2 gates (or a target).' });
  if (data.kind === 'daily') data.kind = 'obstacle';
  const mine = Object.values(db.courses).filter(c => c.author === req.user.name);
  let rec = req.body.code ? db.courses[String(req.body.code).toUpperCase()] : null;
  if (rec && rec.author !== req.user.name && !req.user.dev) return res.status(403).json({ error: 'That course belongs to someone else.' });
  if (!rec) {
    if (mine.length >= 60) return res.status(400).json({ error: 'You have 60 saved courses. Delete one first.' });
    const code = newCode();
    rec = db.courses[code] = { code, created: Date.now(), plays: 0, author: req.user.name };
  } else delete db.scores['c:' + rec.code]; // edited => board reset
  rec.name = data.name; rec.kind = data.kind; rec.data = data; rec.public = req.body.public !== false;
  saveDb();
  res.json({ ok: true, code: rec.code });
});
app.delete('/api/courses/:code', needUser, (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const c = db.courses[code];
  if (!c) return res.status(404).json({ error: 'Course not found.' });
  if (c.author !== req.user.name && !req.user.dev) return res.status(403).json({ error: 'Not your course.' });
  delete db.courses[code]; delete db.scores['c:' + code]; saveDb();
  res.json({ ok: true });
});
app.post('/api/courses/:code/score', needUser, (req, res) => {
  const code = String(req.params.code).toUpperCase();
  if (!db.courses[code]) return res.status(404).json({ error: 'Course not found.' });
  const score = clamp(req.body.score, 1, 5000, NaN);
  if (!Number.isFinite(score)) return res.status(400).json({ error: 'Bad score.' });
  const board = db.scores['c:' + code] = db.scores['c:' + code] || {};
  const prev = board[req.user.name];
  if (!prev || score < prev.score) board[req.user.name] = { score: +score.toFixed(2), time: +clamp(req.body.time, 0, 5000, score).toFixed(2), hits: clamp(req.body.hits, 0, 999, 0) | 0, at: Date.now() };
  saveDb();
  res.json({ ok: true, top: topScores('c:' + code, 5) });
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
  const u = socket.data.user;
  const name = u ? u.name : (cleanStr(data && data.name, 16) || 'Pilot ' + (room.players.size + 1));
  room.players.set(socket.id, { id: socket.id, name, dev: !!(u && u.dev), plane: clamp(data && data.plane, 0, 2, 0) | 0, s: null, fin: null, slot: 0 });
  socket.data.rt = room.code;
  socket.join('rt:' + room.code);
  rtLobby(room);
}
io.use((socket, next) => {
  const tok = socket.handshake.auth && socket.handshake.auth.token;
  socket.data.user = tok ? readToken(tok) : null;
  next();
});
io.on('connection', socket => {
  socket.on('rt:create', data => {
    rtRemove(socket);
    const course = cleanCourse(data && data.course, 'race');
    if (!course) return socket.emit('rt:error', { message: 'That course is not valid.' });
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
  const name=String(data?.name||'').trim().slice(0,16) || ('Pilot '+(room.players.size+1));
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
server.listen(PORT,()=>console.log(`Contrail listening on ${PORT} (data: ${DATA_DIR})`));
