// The planner only sees the team's API observation. Coordinates are never assumed to start at zero.
import { evacuationGoal } from './evacuation.mjs';
import { observeSpawn, createRingEstimator } from './rings.mjs';
import { createTactics } from './tactics.mjs';
import { BagObservations, rateLoot } from './economy.mjs';
import { SpawnRoom, spawnDeparture, clearSpawnDoor } from './spawn.mjs';
import { Survey } from './survey.mjs';
const DELTAS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const HEADS = ['up', 'right', 'down', 'left'];
const GOODS = ['coins', 'cheese', 'bags', 'boots', 'belts', 'armors', 'caps'];
const key = ([x, y]) => x + ',' + y;
const valid = p => Array.isArray(p) && Number.isSafeInteger(p[0]) && Number.isSafeInteger(p[1]);
const manhattan = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const adjacent = (p, i) => [p[0] + DELTAS[i][0], p[1] + DELTAS[i][1]];
const coinCount = m => m.pocket?.coins || 0;
const cheeseCount = m => m.pocket?.cheese || 0;
const gear = (m, type) => (m.equipment?.[type] || 0) > 0;

class Atlas {
  points = new Map();
  nodes = [];
  cells = [];
  walls = [];
  wallSet = new Set();
  spawns = new Set();
  exit = null;
  spawnOrigin = null;
  spawnSites = [];
  spawnRooms = [];
  estimateRings = createRingEstimator();
  previous = new Map();
  histories = new Map();
  collisions = new Map();
  failedProbes = new Map();
  scouts = new Set();
  survey = new Survey();
  estimatedScore = 0;
  economy = new BagObservations();
  lastBank = 0;
  observedTurn = null;
  tail = null;
  bounds = [Infinity, Infinity, -Infinity, -Infinity];

  restore(known) {
    for (const p of known.cells || []) if (valid(p)) this.floor(p);
    for (const p of known.walls || []) if (valid(p)) this.wall(p);
    const spawnCells=(known.spawnCells || []).filter(valid);
    for (const p of spawnCells) this.spawns.add(key(p));
    this.spawnSites = (known.spawnSites || []).filter(valid).map(p => p.slice(0, 2));
    for (const site of this.spawnSites) {
      // The site is a rounded mean and may not itself be a spawn tile.
      // Nearby doors across public floor can belong to an entirely different room.
      const nearest=spawnCells.reduce((best,p)=>!best || manhattan(site,p)<manhattan(site,best) ? p : best,null);
      const room=new SpawnRoom(site,nearest && manhattan(site,nearest)<=9 ? [nearest] : []);
      room.connectSpawnTiles(this);
      this.spawnRooms.push(room);
    }
    if (valid(known.confirmedExit)) this.exit = this.floor(known.confirmedExit).pos;
  }

  floor(p) {
    const k = key(p);
    let node = this.points.get(k);
    if (node) return node;
    const pos = [p[0], p[1]];
    node = {i: this.nodes.length, pos, near: [-1,-1,-1,-1], unknown: 0, stops: 0, lastSeen:0, goods: null, activeFrom: Infinity};
    this.points.set(k, node);
    this.nodes.push(node);
    this.cells.push(pos);
    const b = this.bounds;
    b[0] = Math.min(b[0], pos[0]);
    b[1] = Math.min(b[1], pos[1]);
    b[2] = Math.max(b[2], pos[0]);
    b[3] = Math.max(b[3], pos[1]);
    for (let d = 0; d < 4; d++) {
      const neighborKey = key(adjacent(pos, d));
      const neighbor = this.points.get(neighborKey);
      if (neighbor) {
        node.near[d] = neighbor.i;
        neighbor.near[(d+2)%4] = node.i;
        neighbor.unknown--;
      } else if (!this.wallSet.has(neighborKey)) node.unknown++;
    }
    return node;
  }

  wall(p) {
    const k = key(p);
    if (this.wallSet.has(k) || this.points.has(k)) return;
    this.wallSet.add(k);
    this.walls.push([p[0], p[1]]);
    for (let d = 0; d < 4; d++) {
      const n = this.points.get(key(adjacent(p, d)));
      if (n) n.unknown--;
    }
  }

  observe(a) {
    const t = a.turnNo;
    if (t === this.observedTurn) return;
    this.survey.recordLosses(a);
    const mice = a.mice || [];
    const present = new Set(mice.map(m => m.id));
    for (const [cell,until] of this.failedProbes) if (until<t) this.failedProbes.delete(cell);
    const spawn = !this.histories.size && observeSpawn(this.spawnSites, a);
    let freshRoom=null;
    if (spawn) {
      this.spawnOrigin = spawn;
      freshRoom=this.spawnRooms.find(room=>mice.some(m=>room.known.has(key(m.position)))) ||
        this.spawnRooms.find(room=>!room.known.size && manhattan(room.center,spawn)<=9);
      if (!freshRoom) this.spawnRooms.push(freshRoom=new SpawnRoom(spawn,[]));
      for (const mouse of mice) {
        freshRoom.include(mouse.position);
        this.spawns.add(key(mouse.position));
      }
    }
    for (const result of a.moves || []) {
      const last = this.previous.get(result.mouseId);
      // The jury reports the final position and survival even after a reconnect.
      // A survivor disappearing from our roster after movement reached the exit.
      if (!present.has(result.mouseId) && result.alive === true && ['move','dash'].includes(result.action) &&
          !['dead','recalled','invalid'].includes(result.reason) && valid(result.position)) {
        this.exit = this.floor(result.position).pos;
        if (last?.turn === t-1) {
          this.estimatedScore += 1 + 15 * last.coins;
          this.lastBank = t;
        }
      }
      if (!last || last.turn !== t-1) continue;
      if (last.probe && result.steps === 0) this.failedProbes.set(key(last.probe),t+3);
      const stopped = last.cmd.path?.[result.steps];
      if (valid(stopped) && ['wall','border'].includes(result.reason)) this.wall(stopped);
      if (valid(stopped) && result.reason === 'spawn') this.spawns.add(key(stopped));
      if (valid(stopped) && result.reason === 'collision' && result.steps === 0) {
        // A hidden trap or forbidden spawn can truncate the path before endpoint resolution.
        // After two identical failures, try the next corridor, then allow the cell again.
        const old = this.collisions.get(result.mouseId);
        const at = key(stopped);
        this.collisions.set(result.mouseId,{at, turn:t, until:old?.at === at && old.turn === t-1 ? t+3 : t-1});
      }
    }
    for (const p of a.walls || []) if (valid(p)) this.wall(p);
    for (const p of a.cells || []) if (valid(p)) {
      const node = this.floor(p);
      node.goods = null;
      node.lastSeen = t;
    }
    for (const p of a.spawns || []) if (valid(p)) this.spawns.add(key(p));
    const markedExit = (a.exits || []).find(valid);
    if (markedExit) this.exit = markedExit.slice(0, 2);
    if (!this.spawnOrigin && mice.length) this.spawnOrigin = mice[0].position;
    const moves=new Map((a.moves || []).map(r=>[r.mouseId,r]));
    const residentRooms=new Set();
    for (const m of mice) {
      const node = this.floor(m.position);
      node.goods = null;
      node.lastSeen = t;
      node.stops++;
      const direction = HEADS.indexOf(m.facing);
      if (direction >= 0) node.looked = (node.looked || 0) | (1<<direction);
      const old = this.histories.get(m.id);
      const result=moves.get(m.id);
      let room=freshRoom || (!old && this.spawnRooms.find(r=>r.known.has(key(m.position)))) || null;
      let departedRoom=old?.departedRoom;
      if (old?.room) {
        if (m.immunityTurns>0) { old.room.exits.add(key(m.position)); departedRoom=old.room; }
        else if (!['teleport','trap'].includes(result?.reason) && result?.action!=='dash' &&
            (old.i===node.i || (m.immunityTurns===0 && (t-old.turn===1 && result?.action==='move' ||
              t-old.turn<=3 && old.room.near(m.position))))) room=old.room;
      }
      // Also recover an unclassified resident after reconnecting in mid-trip.
      // Staying on spawn costs exactly ten HP each turn after its grace period.
      if (!room && old?.i===node.i && old.hp-m.hp===10 && old.turn===t-1 && m.immunityTurns===0 &&
          !(a.trapEvents || []).some(e=>e.mouseId===m.id)) room=this.spawnRooms.find(r=>r.near(m.position)) || null;
      if (room && !m.immunityTurns) {
        room.include(m.position);
        this.spawns.add(key(m.position));
        residentRooms.add(room);
      } else room=null;
      const stationary = old && old.turn === t-1 && old.i === node.i ? old.stationary+1 : 0;
      const previous = this.previous.get(m.id);
      const shortcutTurns = (old?.shortcutTurns || 0) + Number(!!previous?.shortcut && previous.turn === t-1);
      this.histories.set(m.id, {turn: t, i: node.i, hp:m.hp, room, departedRoom, stationary, shortcutTurns});
    }
    for (const room of residentRooms) room.connectSpawnTiles(this);
    for (const id of this.histories.keys()) if (!present.has(id)) this.histories.delete(id);
    for (const id of this.collisions.keys()) if (!present.has(id)) this.collisions.delete(id);
    for (const type of GOODS) {
      for (const item of a[type] || []) {
        const p = item?.position || item;
        if (!valid(p)) continue;
        const n = this.floor(p);
        n.goods ??= {turn: t};
        n.goods[type] = ['coins', 'cheese'].includes(type) ? (p[2] ?? 1) : 1;
      }
    }
    for (const event of a.trapEvents || []) {
      if (!['hatch','teleport'].includes(event.type) || !valid(event.position)) continue;
      const node = this.floor(event.position);
      node.activeFrom = t+5;
      node.trap = event.type;
      (this.trapNodes ??= new Set()).add(node);
    }
    this.economy.observe(a);
    this.observedTurn = t;
  }

  midpoint() {
    if (!this.cells.length) return null;
    const [x1,y1,x2,y2] = this.bounds;
    return [Math.round((x1+x2)/2), Math.round((y1+y2)/2)];
  }

  shouldRecall(mice, exit, field, turnsLeft) {
    if (!mice.length || mice.length > 3) { this.tail = null; return false; }
    const group = JSON.stringify([mice.map(m=>m.id).sort(),exit]);
    const turn = this.observedTurn;
    if (this.tail?.group !== group) {
      this.tail = {group, progress:turn, area:this.cells.length, distance:new Map(), mostCoins:0};
    }
    const tail = this.tail;
    let coins = 0;
    for (const m of mice) {
      coins += coinCount(m);
      if (!exit) continue;
      const length = field[this.points.get(key(m.position)).i];
      const distance = length >= 0 ? length : manhattan(m.position,exit)*1.5;
      if (distance < (tail.distance.get(m.id) ?? Infinity)) {
        tail.distance.set(m.id,distance);
        tail.progress = turn;
      }
    }
    if (coins > tail.mostCoins || this.cells.length >= tail.area+4) {
      tail.progress = turn;
      tail.area = this.cells.length;
      tail.mostCoins = Math.max(coins,tail.mostCoins);
    }
    if (turnsLeft <= 40) return false;
    const recallCost = Math.ceil(this.estimatedScore*0.005*mice.length) + mice.length + 15*coins;
    if (coins === 0 && recallCost < 15 && mice.every(m => this.histories.get(m.id).stationary >= 16)) return true;
    const idle = turn-tail.progress;
    // Compare the whole cargo plus the loss penalty with the estimated earning time recovered,
    // allowing five turns for respawn. Exclude time since the last bank from the rate estimate.
    const rate = Math.max(1,Math.min(12,this.estimatedScore / Math.max(1,this.lastBank)));
    const recovered = Math.min(120,idle-5,turnsLeft-5);
    return idle >= 32 && rate*recovered > recallCost;
  }
}

function ballCells(a, atlas) {
  const danger = new Set();
  for (const ball of a.traps || []) {
    if (ball.type !== 'ball' || ball.active === false || !valid(ball.position)) continue;
    let p = ball.position;
    let dir = HEADS.indexOf(ball.facing);
    danger.add(key(p));
    if (dir < 0) continue;
    for (let step = 0; step < 4; step++) {
      if (atlas.wallSet.has(key(adjacent(p, dir)))) dir = (dir+2)%4;
      p = adjacent(p, dir);
      if (atlas.wallSet.has(key(p))) break;
      danger.add(key(p));
    }
  }
  return danger;
}

// Flood through known corridors. A bounded local search keeps a large official arena practical.
// All arrays are indexed by stable cell ids, and shared for the ten searches in a turn.
class Search {
  constructor(atlas,limit=6000) {
    this.atlas = atlas;
    this.dist = new Int32Array(atlas.nodes.length);
    this.parent = new Int32Array(atlas.nodes.length);
    this.mark = new Int16Array(atlas.nodes.length);
    this.queue = new Int32Array(Math.min(limit, atlas.nodes.length));
    this.stamp = 0;
  }
  run(start, forbidden, spawning, room) {
    const {atlas, queue, dist, parent, mark} = this;
    const stamp = ++this.stamp;
    const first = atlas.points.get(key(start)).i;
    queue[0] = first;
    dist[first] = 0;
    parent[first] = -1;
    mark[first] = stamp;
    let length = 1;
    for (let i = 0; i < length && length < queue.length; i++) {
      const from = atlas.nodes[queue[i]];
      for (const id of from.near) {
        if (id < 0 || mark[id] === stamp || forbidden.has(id)) continue;
        if (atlas.spawnIds.has(id) && (!spawning || (room ?
          !room.known.has(key(atlas.nodes[id].pos)) || !room.near(from.pos) || room.exits.has(key(from.pos)) :
          !atlas.spawnIds.has(from.i)))) continue;
        mark[id] = stamp;
        parent[id] = from.i;
        dist[id] = dist[from.i]+1;
        queue[length++] = id;
        if (length === queue.length) break;
      }
    }
    this.length = length;
  }
  has(id) { return id !== undefined && this.mark[id] === this.stamp; }
  path(id, limit) {
    const route = [];
    while (this.dist[id] > limit) id = this.parent[id];
    while (this.parent[id] >= 0) {
      route.push(this.atlas.nodes[id].pos);
      id = this.parent[id];
    }
    return route.reverse();
  }
}

// Distances back from the exit guide a mouse even if it is farther away than its local search.
function exitDistances(atlas, exitPoint) {
  const end = exitPoint && atlas.points.get(key(exitPoint));
  const cache = atlas.exitField;
  if (cache && cache.end === end && cache.size === atlas.nodes.length && cache.spawns === atlas.spawns.size) return cache.dist;
  const dist = new Int32Array(atlas.nodes.length).fill(-1);
  if (end) {
    const queue = new Int32Array(atlas.nodes.length);
    queue[0] = end.i;
    dist[end.i] = 0;
    let length = 1;
    for (let i = 0; i < length; i++) {
      const from = atlas.nodes[queue[i]];
      if (atlas.spawnIds.has(from.i)) continue;
      for (const id of from.near) if (id >= 0 && dist[id] < 0) {
        dist[id] = dist[from.i]+1;
        queue[length++] = id;
      }
    }
  }
  atlas.exitField = {end, size:atlas.nodes.length, spawns:atlas.spawns.size, dist};
  return dist;
}

function attack(mouse, enemies, search, atlas, blocking, engage) {
  if (mouse.dashCooldown > 0 || coinCount(mouse) >= 3) return null;
  const d = HEADS.indexOf(mouse.facing);
  if (d < 0) return null;
  let best = null;
  for (const e of enemies) {
    if (!e.seenBy?.includes(mouse.id) || e.immunityTurns > 0 || gear(e, 'armor')) continue;
    const enemyDir = HEADS.indexOf(e.facing);
    const damage = enemyDir === d ? 50 : enemyDir === (d+2)%4 ? 20 : 30;
    const lethal = e.hp > 0 && e.hp <= damage;
    const favorable = engage && !coinCount(mouse) && damage >= 30 && mouse.hp >= 65 &&
      e.hp > 0 && (e.hp <= mouse.hp || damage === 50);
    if (!lethal && !favorable) continue;
    const landing = adjacent(e.position,(d+2)%4);
    const id = atlas.points.get(key(landing))?.i;
    if (blocking.has(key(landing)) || !search.has(id)) continue;
    const n = search.dist[id], base = 8 + 2*Number(gear(mouse,'boots'));
    const boost = n > base;
    if (n > base+3 || (boost && (cheeseCount(mouse) === 0 || mouse.hp < 65))) continue;
    const value = (lethal ? 100 : 0) + (coinCount(e)+damage/50)/(n+2);
    if (!best || value > best.value) {
      const path = search.path(id, base+3);
      best = {value, path, target:e.position, reason:lethal ? 'Добить видимую мышь одним рывком' :
        'Ударить сбоку или сзади по боевому приказу',cmd:{id:mouse.id,target:e.id,path:[...path,e.position],...(boost ? {boost:true} : {})}};
    }
  }
  return best;
}

function shieldFacing(mouse, enemies) {
  if (mouse.hp <= 20 || mouse.hp > 50 || mouse.immunityTurns > 0 || gear(mouse,'armor')) return null;
  const current = HEADS.indexOf(mouse.facing);
  for (const e of enemies) {
    const dir = HEADS.indexOf(e.facing);
    if (dir < 0 || e.dashCooldown > 0 || !valid(e.position)) continue;
    // In an adjacent head-on attack the enemy already has line of sight and needs no travel.
    if (manhattan(adjacent(e.position,dir),mouse.position) !== 0) continue;
    const opposite = (dir+2)%4;
    const damage = current === dir ? 50 : current === opposite ? 20 : 30;
    if (damage >= mouse.hp && current !== opposite) return HEADS[opposite];
  }
  return null;
}

// Passing over a pile does not collect it. A shorter first leg sometimes still
// reaches the same exit on the same future turn because the last leg was short.
function collectOnReturn(path,goal,mouse,c) {
  const speed=mouse.speed || 5, length=c.search.dist[goal.id];
  const spare=(gear(mouse,'belt') ? 7 : 5)-coinCount(mouse);
  if (length <= speed || spare <= 0) return;
  const remainingTurns=Math.ceil((length-path.length)/speed);
  let bestStop=path.length, bestGain=0;
  for (let i=path.length-1;i>=0;i--) {
    if (Math.ceil((length-i-1)/speed)>remainingTurns) break;
    const cell=c.atlas.points.get(key(path[i]));
    const gain=Math.min(spare,cell.goods?.coins || 0);
    if (gain>bestGain && !c.claimed.has(cell.i) && !c.blocked.has(key(cell.pos)) &&
        !(c.mode==='cautious' && !mouse.immunityTurns && !gear(mouse,'armor') && c.enemyApproach.has(key(cell.pos)))) {
      bestStop=i+1;
      bestGain=gain;
    }
  }
  path.length=bestStop;
}

function returnPolicy(c,m,start) {
  const {exit,field,mode,stepsLeft,squadSize,instruction}=c;
  const coins = coinCount(m), cap = gear(m,'belt') ? 7 : 5, speed = m.speed || 5;
  const dist = field[start.i];
  const homeDistance = !exit ? Infinity : dist >= 0 ? dist : manhattan(start.pos,exit)*1.5;
  if (c.waypoint) return {homeAllowed:!!exit && !manhattan(c.waypoint,exit),forced:false,homeDistance};
  const turnsHome = Math.ceil(homeDistance/speed);
  const finalRun = !!exit && stepsLeft <= turnsHome + Math.min(5,squadSize-1) + 1;
  const hurt = (m.hp ?? 100) <= 50;
  const auto = instruction === 'auto';
  const escape = (auto && mode === 'evacuate') || instruction === 'escape';
  const fetch = (auto && c.escort) || instruction === 'coins';
  const homeAllowed = escape || (fetch ? coins>0 : auto);
  const forced = escape || (fetch && coins>0) || (auto && ((homeAllowed && finalRun) || coins>=cap ||
    (mode === 'cautious' && coins>=2) || (hurt && coins>=1 && !cheeseCount(m))));
  return {homeAllowed,forced,homeDistance};
}

function goalForMouse(c, m, start) {
  const {atlas, search:s, mode, exit, claimed, midpoint, pois, squadSize, scouts,forced,homeAllowed} = c;
  const greedy = mode === 'greedy';
  const coins = coinCount(m), speed = m.speed || 5;
  const focusNode = exit && atlas.points.get(key(exit));
  const reachable = focusNode && s.has(focusNode.i);
  if (forced) {
    const route = evacuationGoal(c,m,start);
    if (route) return route;
  }
  const ordered = c.tactics.goal(c,m,start);
  if (ordered) return ordered;
  if (!exit && scouts.has(m.id) && !greedy) {
    const route = evacuationGoal(c,m,start);
    if (route) return route;
  }
  let best = null;
  const consider = (id,value,role,reason) => {
    if (!best || value > best.value) best = {id,value,role,reason};
  };
  for (let j = 0; j < s.length; j++) {
    const id = s.queue[j], n = atlas.nodes[id], length = s.dist[id];
    const turns = Math.ceil(length/speed);
    if (length === 0) continue;
    // An exit is shared across turns, but never use it as a scout destination.
    if (exit && n.pos[0] === exit[0] && n.pos[1] === exit[1]) {
      if (homeAllowed) {
        const deliver = greedy ? (coins ? 0.15 : 0.1) :
          ((coins ? 3+coins*5.4 : 0.8) + (squadSize <= 3 ? 5 : 0)) / (1 + 0.42*turns);
        consider(id, deliver, 'evacuate', 'Сдать накопленные монеты и открыть следующий поход');
      }
      continue;
    }
    if (n.goods && !claimed.has(id) && !forced && !c.blocked.has(key(n.pos))) {
      const pickup=rateLoot(c,m,n,length,mode);
      if (pickup) consider(id,pickup.value,'collect',pickup.reason);
    }
    if (claimed.has(id)) continue;
    if (!greedy && !forced && !coins && squadSize > 3 && !atlas.spawnIds.has(id)) {
      const age = atlas.observedTurn-n.lastSeen;
      if (age >= 12) {
        const rescout = Math.min(age/20,3.5)/(1+turns*0.55);
        consider(id,rescout,'explore','Проверить, пополнилась ли добыча в знакомом коридоре');
      }
    }
    const probe = !exit && n.stops === 0;
    if (!n.unknown && !probe) continue;
    let score = (n.unknown ? 2.3 : 0.8) + Math.min(n.unknown,3)*0.35;
    score /= 1+turns*0.27+Math.min(4,n.stops)*1.8;
    if (exit && !reachable) score /= 1+manhattan(n.pos,exit)*0.04;
    if (!exit && midpoint) {
      score += 0.55 / (1+manhattan(n.pos,midpoint)*0.10) / (1+n.stops);
      if (atlas.spawnOrigin) score += Math.min(0.7, manhattan(n.pos,atlas.spawnOrigin)*0.02) / (1+turns*0.25);
    }
    if (!greedy) {
      for (const prior of pois) if (manhattan(prior,n.pos) <= 3) score *= 0.6;
    }
    if (greedy && exit && reachable && coins > 0) score *= 0.02;
    if (exit && reachable && coins > 0 && !greedy) score *= 0.45;
    consider(id,score,'explore',probe && !n.unknown ? 'Проверить клетку у предполагаемого центра':'Открыть неизвестный коридор');
  }
  return best;
}

export function createPlanner(checkpoint) {
  let roundId, atlas;
  return {
    plan(arena, options = {}) {
      if (!atlas || arena.roundId !== roundId || arena.turnNo < atlas.observedTurn) {
        atlas = new Atlas();
        roundId = arena.roundId;
        if (checkpoint?.known && checkpoint.roundId === roundId && arena.turnNo >= checkpoint.turnNo)
          atlas.restore(checkpoint.known);
        checkpoint = null;
      }
      atlas.observe(arena);
      const mice = (arena.mice || []).filter(m => valid(m.position));
      const enemies = arena.enemy || [];
      const exit = valid(options.exit) ? options.exit : atlas.exit;
      atlas.spawnIds = new Set([...atlas.spawns].map(k => atlas.points.get(k)?.i).filter(i => i !== undefined));
      const rings = atlas.estimateRings({ spawnSites:atlas.spawnSites, cells:atlas.cells, walls:atlas.walls, exit });
      const field = exitDistances(atlas, exit), midpoint = rings?.center || atlas.midpoint();
      const balls = ballCells(arena,atlas);
      const ballIds = new Set([...balls].map(k => atlas.points.get(k)?.i).filter(i=>i !== undefined));
      const hazards = new Set(ballIds);
      for (const node of atlas.trapNodes || []) if (node.activeFrom <= arena.turnNo) hazards.add(node.i);
      const blocked = new Set([...enemies, ...mice].filter(m=>valid(m.position)).map(m=>key(m.position)));
      const enemyApproach = new Set();
      for (const e of enemies) {
        const direction=HEADS.indexOf(e.facing);
        if (direction < 0 || !valid(e.position) || e.dashCooldown > 1) continue;
        let p=e.position;
        for (let i=0;i<4;i++) {
          p=adjacent(p,direction);
          if (atlas.wallSet.has(key(p))) break;
          enemyApproach.add(key(p));
        }
      }
      const claimed = new Set(), pois = [];
      const tactics = createTactics(arena,options,mice,atlas);
      const surveyors=mice.filter(m=>{
        const o=tactics.forMouse(m);
        return ((o.mode==='evacuate' && o.instruction==='auto') || o.instruction==='escape') && !o.waypoint && !o.manual && !o.step;
      });
      if (surveyors.length || atlas.survey.assignments.size) atlas.survey.begin(atlas,surveyors,mice,rings);
      const surveyIds=new Set(surveyors.map(m=>m.id));
      const scouts = atlas.scouts;
      const [minX,minY,maxX,maxY] = atlas.bounds;
      if (!exit && Math.min(maxX-minX,maxY-minY) >= 12) {
        const nearest = mice.filter(m=>tactics.forMouse(m).mode !== 'greedy').sort((a,b) => manhattan(a.position,midpoint)-manhattan(b.position,midpoint));
        if (arena.turnNo%20 === 1) scouts.clear();
        for (const id of scouts) if (!atlas.histories.has(id)) scouts.delete(id);
        for (const m of nearest) {
          if (scouts.size >= 2) break;
          scouts.add(m.id);
        }
      } else scouts.clear();
      const localSearch = new Search(atlas);
      const waypointSearch = atlas.nodes.length>6000 && mice.some(m=>tactics.forMouse(m).waypoint) ?
        new Search(atlas,atlas.nodes.length) : localSearch;
      const stepsLeft = Math.max(0,(options.turnLimit ?? 900)-arena.turnNo+1);
      const shared = {atlas, exit, midpoint, rings, field, claimed, pois, blocked, enemyApproach, stepsLeft, squadSize:mice.length, scouts,tactics};
      const command = {roundId:arena.roundId,turnNo:arena.turnNo,mice:[]};
      const decisions = [];
      const tailStalled = atlas.shouldRecall(mice,exit,field,stepsLeft);
      const occupiedRooms=new Set(mice.map(m=>atlas.histories.get(m.id).room).filter(Boolean));
      const recall = tailStalled && tactics.allowRecall && !occupiedRooms.size;
      if (recall) command.recall = true;
      for (const m of tactics.ordered) {
        const origin = key(m.position), start = atlas.points.get(origin);
        const {room,departedRoom}=atlas.histories.get(m.id);
        const order = tactics.forMouse(m);
        const search = order.waypoint ? waypointSearch : localSearch;
        const context = {...shared,...order,search,survey:surveyIds.has(m.id) ? atlas.survey : null};
        Object.assign(context,returnPolicy(context,m,start));
        const {mode,waypoint,instruction,homeAllowed,forced} = context;
        blocked.delete(origin);
        let cmd = {id:m.id}, path = [], target = null, role = 'wait', reason = 'Уступить занятую клетку', shortcut = false;
        let markerStatus='paused';
        let probe = null;
        const enemyNear = enemies.some(e => valid(e.position) && manhattan(m.position,e.position) <= 7 && !(e.dashCooldown > 0));
        const guard = !room && mode !== 'greedy' && shieldFacing(m,enemies);
        const manual = tactics.manual(m,atlas,blocked);
        if (manual) { ({cmd,path,target,role,reason} = manual); }
        else if (recall) { role = 'recall'; reason = 'Задержка остатка отряда обходится дороже отзыва'; }
        else if (mode !== 'greedy' && cheeseCount(m) > 0 && ((m.hp <= 50) || (m.hp <= 75 && ((waypoint ? enemyApproach.has(origin) : enemyNear) || balls.has(origin)))) &&
            !(exit && stepsLeft <= 1 && manhattan(m.position,exit) <= (m.speed || 5))) {
          cmd.heal = 1;
          role = 'heal'; reason = 'Восстановить до 50 HP одним сыром';
        } else if (guard) {
          cmd.facing = guard;
          reason = 'Встретить возможный удар спереди за 20 HP';
        } else {
          const forbidden = new Set((mode !== 'greedy' && !gear(m,'cap')) ? hazards : []);
          if (!gear(m,'cap')) context.survey?.forbidRecentLosses(forbidden,atlas);
          const collision = atlas.collisions.get(m.id);
          if (collision?.until >= arena.turnNo) forbidden.add(atlas.points.get(collision.at)?.i);
          context.forbidden=forbidden;
          search.run(m.position,forbidden,atlas.spawns.has(origin),room);
          const relaxTraps = () => {
            if (!forbidden.size || mode === 'cautious') return false;
            const fallback = new Set(forbidden);
            for (const node of atlas.trapNodes || []) {
              if (!ballIds.has(node.i) && (node.trap === 'teleport' || m.hp > 50)) fallback.delete(node.i);
            }
            if (collision?.until >= arena.turnNo) fallback.add(atlas.points.get(collision.at)?.i);
            if (!gear(m,'cap')) context.survey?.forbidRecentLosses(fallback,atlas);
            if (fallback.size === forbidden.size) return false;
            search.run(m.position,fallback,atlas.spawns.has(origin),room);
            return true;
          };
          const destination = exit || (scouts.has(m.id) && midpoint);
          const endId = destination && atlas.points.get(key(destination))?.i;
          let relaxed = false, safeShortcut = null;
          if (!waypoint && typeof endId === 'number' && !search.has(endId) && !gear(m,'cap') &&
              (scouts.has(m.id) || field[start.i] >= 0 && (coinCount(m) >= 3 || mode === 'evacuate' ||
                stepsLeft <= 12 || atlas.histories.get(m.id).stationary >= 2))) {
            if (forced && exit && field[start.i] > (m.speed || 5)*20 && !waypoint) {
              const candidate = evacuationGoal({...context,detourLength:field[start.i]},m,start);
              if (candidate?.shortcut) safeShortcut = candidate;
            }
            if (!safeShortcut) relaxed = relaxTraps();
          }
          const engage = instruction === 'fight';
          const strikeBlocked = !homeAllowed && exit ? new Set(blocked).add(key(exit)) : blocked;
          const strike = !room && (engage || (mode !== 'greedy' && mode !== 'cautious')) && !forced && !waypoint && stepsLeft > 3 &&
            attack(m,tactics.attackEnemies(m,enemies),search,atlas,strikeBlocked,engage);
          if (strike) {
            cmd = strike.cmd; path = strike.path; target = strike.target; role = 'attack'; reason = strike.reason;
          } else {
            // A known safe route to a captain's marker already includes the
            // way out of the spawn room. Avoid picking a different doorway.
            const needsDoor=!waypoint || !search.has(atlas.points.get(key(waypoint))?.i);
            let goal = (needsDoor && spawnDeparture(context,m,start,room)) ||
              (occupiedRooms.has(departedRoom) && clearSpawnDoor(context,m,start,departedRoom)) ||
              safeShortcut || goalForMouse(context,m,start);
            // The only remaining frontier can itself sit behind a known trap, before the
            // exit is first observed. Standing and turning cannot reveal a different corridor.
            if (!goal && !waypoint && !relaxed && relaxTraps()) goal = goalForMouse(context,m,start);
            if (goal) {
              target = goal.probe || atlas.nodes[goal.id].pos;
              probe = goal.probe;
              path = probe ? [probe] : search.path(goal.id,m.speed || 5);
              if (goal.role==='evacuate' && exit && manhattan(target,exit)===0 && mode!=='greedy') {
                collectOnReturn(path,goal,m,context);
              }
              // Pickup is only on the final square. A free stop on our route can bank extra loot.
              if (mode !== 'greedy' && goal.role === 'collect' && search.dist[goal.id] > (m.speed || 5)) {
                for (let i = path.length-1; i >= Math.floor(path.length/2); i--) {
                  const n = atlas.points.get(key(path[i]));
                  if (!claimed.has(n.i) && n.goods?.coins && !blocked.has(key(n.pos))) { path.length = i+1; break; }
                }
              }
              const occupiedEnd = pos => blocked.has(key(pos)) || (exit && !homeAllowed && manhattan(pos,exit)===0);
              while (path.length && occupiedEnd(path.at(-1))) path.pop();
              if (path.length > 1 && atlas.histories.get(m.id).stationary >= 2 &&
                  atlas.collisions.get(m.id)?.turn >= arena.turnNo-1) {
                const stagger = 1 + (arena.turnNo % path.length);
                if (!occupiedEnd(path[stagger-1])) path.length = stagger;
              }
              if (path.length) cmd.path = path;
              else if (goal.facing) cmd.facing = goal.facing;
              shortcut = goal.shortcut;
              role = goal.role; reason = goal.reason;
              if (waypoint) {
                markerStatus=goal.markerStatus || 'approaching';
                if (markerStatus==='waiting' && path.length) markerStatus='approaching';
                if (role==='depart') reason+=' на пути к отметке';
                if (markerStatus==='approaching' && !path.length && !cmd.facing) {
                  markerStatus='waiting'; reason='Путь к отметке временно занят · повторить на следующем ходу';
                }
              }
              if (goal.survey) context.survey.assign(m,goal.id,search.dist[goal.id]);
              if (role === 'collect' || role === 'explore' || role === 'split') { claimed.add(goal.id); pois.push(target); }
            }
            if (!waypoint && !path.length && (!target || manhattan(target,m.position) > 0) && (start.unknown || !goal)) {
              // Turn toward unobserved cells. This also unlocks rearward corridors at the spawn.
              let d = DELTAS.findIndex((_,i) => start.near[i] < 0 && !atlas.wallSet.has(key(adjacent(m.position,i))) && HEADS[i] !== m.facing);
              if (d < 0) d = (HEADS.indexOf(m.facing)+1)%4;
              cmd.facing = HEADS[d]; role = 'explore'; reason = 'Развернуться и осмотреть коридор';
            }
          }
        }
        const end = path.at(-1) || m.position;
        blocked.add(key(end));
        const endId = path.length ? atlas.points.get(key(end))?.i : undefined;
        if (endId !== undefined) claimed.add(endId);
        tactics.remember(m,path);
        command.mice.push(cmd);
        atlas.previous.set(m.id,{cmd,turn:arena.turnNo,coins:coinCount(m),shortcut,probe});
        const decision={id:m.id,role,reason,target,path};
        if (order.marker) {
          const {scope,position,reachedTurn}=order.marker;
          decision.waypoint={scope,position,status:reachedTurn===undefined ? markerStatus : 'reached'};
          if (reachedTurn===arena.turnNo) decision.reason='Отметка достигнута. '+reason;
          else if (waypoint && markerStatus==='paused') decision.reason=reason+' · отметка сохранена';
        }
        decisions.push(decision);
      }
      for (const id of atlas.previous.keys()) if (!atlas.histories.has(id)) atlas.previous.delete(id);
      const known = {cells:atlas.cells,walls:atlas.walls,exit:exit ? [...exit] : null};
      if (atlas.spawnSites.length) known.spawnSites = atlas.spawnSites;
      if (atlas.spawns.size) known.spawnCells = [...atlas.spawns].map(k => k.split(',').map(Number));
      if (atlas.exit) known.confirmedExit = [...atlas.exit];
      if (rings) known.rings = rings;
      return {command,decisions,known};
    }
  };
}
