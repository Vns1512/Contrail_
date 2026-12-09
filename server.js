const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 45000 });
const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname)));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'Contrail Online CTF' }));

const BASES = {
  blue: { x: -7200, y: -400, a: 0.35 },
  red:  { x: 7600, y: 4900, a: -2.8 }
};
const players = new Map();
const score = { blue: 0, red: 0 };
const flags = {
  blue: { x: BASES.blue.x, y: BASES.blue.y, carrier: null, dropped: false },
  red:  { x: BASES.red.x, y: BASES.red.y, carrier: null, dropped: false }
};
let winner = null;
const clamp = (n, lo, hi, fallback = 0) => Number.isFinite(Number(n)) ? Math.max(lo, Math.min(hi, Number(n))) : fallback;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function spawnFor(team) {
  const base = BASES[team];
  const count = [...players.values()].filter(p => p.team === team).length;
  const offset = (count % 5 - 2) * 150;
  return { x: base.x - Math.sin(base.a) * offset, y: base.y + Math.cos(base.a) * offset, a: base.a };
}
function resetFlag(team) {
  flags[team] = { x: BASES[team].x, y: BASES[team].y, carrier: null, dropped: false };
}
function dropCarriedFlag(player) {
  for (const team of ['blue', 'red']) {
    if (flags[team].carrier === player.id) {
      flags[team] = { x: player.x, y: player.y, carrier: null, dropped: true };
    }
  }
}
function respawn(player) {
  dropCarriedFlag(player);
  const s = spawnFor(player.team);
  player.x = s.x; player.y = s.y; player.a = s.a;
  player.alt = 650; player.v = 650; player.hp = 100;
  player.respawn = true; player.respawnUntil = Date.now() + 700;
  player.cooldown = Date.now() + 3000;
}
function publicState(forId) {
  const me = players.get(forId);
  return {
    players: [...players.values()].map(p => ({ id:p.id, team:p.team, name:p.name, x:p.x, y:p.y, a:p.a, v:p.v, alt:p.alt, hp:p.hp, plane:p.plane, ab:p.ab })),
    flags: JSON.parse(JSON.stringify(flags)), score: { ...score }, winner,
    you: me ? { hp:me.hp, x:me.x, y:me.y, a:me.a, respawn:me.respawn } : null
  };
}
function broadcast() {
  for (const id of players.keys()) io.to(id).emit('ctf:state', publicState(id));
}
function updateFlags() {
  if (winner) return;
  for (const team of ['blue', 'red']) {
    const carrier = flags[team].carrier && players.get(flags[team].carrier);
    if (carrier) { flags[team].x = carrier.x; flags[team].y = carrier.y; }
  }
  for (const p of players.values()) {
    if (p.hp <= 0 || Date.now() < p.respawnUntil) continue;
    const enemy = p.team === 'blue' ? 'red' : 'blue';
    const enemyFlag = flags[enemy];
    if (!enemyFlag.carrier && dist(p, enemyFlag) < 230) {
      enemyFlag.carrier = p.id; enemyFlag.dropped = false;
      io.emit('ctf:message', { text: p.team.toUpperCase() + ' TEAM PICKED UP THE FLAG' });
    }
    const ownFlag = flags[p.team];
    if (ownFlag.dropped && !ownFlag.carrier && dist(p, ownFlag) < 230) {
      resetFlag(p.team);
      io.emit('ctf:message', { text:p.team.toUpperCase() + ' FLAG RETURNED TO BASE' });
    }
    if (enemyFlag.carrier === p.id && dist(p, BASES[p.team]) < 300 && !ownFlag.carrier && !ownFlag.dropped) {
      score[p.team]++;
      resetFlag(enemy);
      io.emit('ctf:message', { text: p.team.toUpperCase() + ' TEAM SCORED A FLAG!' });
      if (score[p.team] >= 3) winner = p.team;
    }
  }
  // A dropped flag returns automatically after 18 seconds.
  for (const team of ['blue', 'red']) {
    const f = flags[team];
    if (f.dropped && !f.dropAt) f.dropAt = Date.now() + 18000;
    if (f.dropped && f.dropAt && Date.now() > f.dropAt) resetFlag(team);
  }
}

io.on('connection', socket => {
  socket.on('ctf:join', data => {
    if (players.has(socket.id)) return;
    if (players.size === 0) { score.blue = 0; score.red = 0; winner = null; resetFlag('blue'); resetFlag('red'); }
    const counts = { blue:0, red:0 };
    for (const p of players.values()) counts[p.team]++;
    const team = counts.blue <= counts.red ? 'blue' : 'red';
    const spawn = spawnFor(team);
    const player = {
      id:socket.id, team, name:'Pilot ' + (players.size + 1), plane:clamp(data && data.plane,0,2,0),
      x:spawn.x, y:spawn.y, a:spawn.a, v:650, alt:650, hp:100, ab:false,
      lastFire:0, cooldown:0, respawn:false, respawnUntil:0
    };
    players.set(socket.id, player);
    socket.emit('ctf:joined', { id:socket.id, team, spawn });
    io.emit('ctf:message', { text:player.name + ' joined ' + team.toUpperCase() });
    broadcast();
  });
  socket.on('ctf:update', data => {
    const p = players.get(socket.id); if (!p || p.hp <= 0) return;
    p.x = clamp(data.x,-25000,25000,p.x); p.y = clamp(data.y,-25000,25000,p.y);
    p.a = clamp(data.a,-Math.PI*4,Math.PI*4,p.a);
    p.v = clamp(data.v,0,2200,p.v); p.alt = clamp(data.alt,0,3000,p.alt);
    p.plane = clamp(data.plane,0,2,p.plane); p.ab = !!data.ab;
    p.respawn = false;
    updateFlags();
  });
  socket.on('ctf:fire', data => {
    const p = players.get(socket.id); if (!p || p.hp <= 0 || Date.now() < p.cooldown) return;
    if (Date.now() - p.lastFire < 180) return;
    p.lastFire = Date.now();
    const sx = p.x, sy = p.y;
    const angle = p.a;
    const alt = p.alt;
    const range = 1050;
    let hit = null;
    for (const target of players.values()) {
      if (target.id === p.id || target.team === p.team || target.hp <= 0) continue;
      const dx = target.x - sx, dy = target.y - sy;
      const along = dx * Math.cos(angle) + dy * Math.sin(angle);
      const side = Math.abs(-dx * Math.sin(angle) + dy * Math.cos(angle));
      if (along > 0 && along < range && side < 95 && Math.abs(target.alt - alt) < 190) { hit = target; break; }
    }
    if (hit) {
      hit.hp -= 25;
      io.to(hit.id).emit('ctf:hit', { target:hit.id, by:p.id });
      if (hit.hp <= 0) {
        dropCarriedFlag(hit);
        io.emit('ctf:message', { text:hit.name + ' was shot down!' });
        setTimeout(() => { const current=players.get(hit.id); if (current && current.hp<=0) respawn(current); }, 1200);
      }
    }
  });
  socket.on('ctf:crash', () => {
    const p=players.get(socket.id); if (!p || p.hp<=0) return;
    p.hp=0; dropCarriedFlag(p);
    io.emit('ctf:message', { text:p.name + ' crashed!' });
    setTimeout(() => { const current=players.get(socket.id); if (current && current.hp<=0) respawn(current); }, 1200);
  });
  socket.on('ctf:leave', () => { const p=players.get(socket.id); if(p) dropCarriedFlag(p); players.delete(socket.id); broadcast(); });
  socket.on('disconnect', () => { const p=players.get(socket.id); if(p) dropCarriedFlag(p); players.delete(socket.id); broadcast(); });
});
setInterval(() => { updateFlags(); broadcast(); }, 50);
server.listen(PORT, () => console.log(`Contrail Online CTF listening on ${PORT}`));
