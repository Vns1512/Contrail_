const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' }, pingInterval: 20000, pingTimeout: 45000 });
const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname)));
app.get('/health', (_req, res) => res.json({ ok: true, game: 'Contrail Online CTF', rooms: rooms.size }));

const BASES = {
  blue: { x: -7200, y: -400, a: 0.35 },
  red:  { x: 7600, y: 4900, a: -2.8 }
};
const rooms = new Map();
const MAX_PLAYERS = 8;
const clamp = (n, lo, hi, fallback = 0) => Number.isFinite(Number(n)) ? Math.max(lo, Math.min(hi, Number(n))) : fallback;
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
server.listen(PORT,()=>console.log(`Contrail Online CTF listening on ${PORT}`));
