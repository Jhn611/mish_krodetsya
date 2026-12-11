import { opening } from './evacuation.mjs';

const pointKey = ([x,y]) => `${x},${y}`;
const distance = (a,b) => Math.abs(a[0]-b[0]) + Math.abs(a[1]-b[1]);
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isSafeInteger);
const coins = mouse => mouse.pocket?.coins || 0;
const modes = new Set(['balanced','greedy','cautious','evacuate','escort']);
const instructions = new Set(['auto','coins','escape','split','fight','explore','gather']);
const directions = ['up','right','down','left'];
const steps = [[0,-1],[1,0],[0,1],[-1,0]];
const ownEntry = (object,id) => object && Object.hasOwn(object,id) ? object[id] : undefined;

// Use graph distance within a few cells of the destination. Mice on opposite
// sides of a wall can be close on the map and still be in different corridors.
function vicinity(atlas,destination,limit=4,reverseSpawns=false) {
  const at = atlas.points.get(pointKey(destination));
  const radii = new Map();
  if (!at) return radii;
  const queue = [at.i];
  radii.set(at.i,0);
  for (let j = 0; j < queue.length; j++) {
    const node = atlas.nodes[queue[j]], radius = radii.get(node.i);
    if (radius === limit) continue;
    for (const next of node.near) {
      if (next < 0 || radii.has(next)) continue;
      if (reverseSpawns && atlas.spawnIds.has(node.i) && !atlas.spawnIds.has(next)) continue;
      radii.set(next,radius+1);
      queue.push(next);
    }
  }
  return radii;
}

function waypointGoal(c,mouse,start,destination) {
  const {atlas,search,blocked}=c;
  const marker=pointKey(destination), tile=atlas.points.get(marker);
  const wall=atlas.wallSet.has(marker);
  const occupied=blocked.has(marker) || (c.exit && !c.homeAllowed && !distance(c.exit,destination));
  if (tile && !occupied && search.has(tile.i)) {
    return {id:tile.i,role:'rally',reason:tile.i===start.i ? 'Мышь у отметки капитана' : 'Кратчайший разведанный маршрут к отметке'};
  }
  // A wall cannot be entered. A team marker occupied by another mouse still
  // gathers the squad on adjacent cells, in walking-distance order.
  if (wall || occupied) {
    let neighbor=null;
    for (const [dx,dy] of steps) {
      const k=pointKey([destination[0]+dx,destination[1]+dy]);
      const n=atlas.points.get(k);
      if (!n || !search.has(n.i) || blocked.has(k) || (!c.homeAllowed && c.exit && !distance(n.pos,c.exit))) continue;
      if (!neighbor || search.dist[n.i]<search.dist[neighbor.i]) neighbor=n;
    }
    if (neighbor) return {id:neighbor.i,role:'rally',reason:wall ? 'В точке стена · подойти к ближайшей доступной стороне' :
      'Отметка занята · подойти к ближайшей свободной клетке'};
    if (occupied && tile && search.has(tile.i) && !wall) {
      return approach(c,start,destination,'rally','Собраться у занятой отметки');
    }
  }
  // For a missing connection only the known part has an exact distance. Try
  // the reachable opening with the lowest optimistic total. Re-rank every
  // turn; a newly seen wall or corridor changes this choice immediately.
  let best=null, bestCost=Infinity, bestRemaining=Infinity;
  for (let j=0;j<search.length;j++) {
    const id=search.queue[j], node=atlas.nodes[id];
    if (!node.unknown || blocked.has(pointKey(node.pos)) || (!c.homeAllowed && c.exit && !distance(node.pos,c.exit))) continue;
    for (let d=0;d<steps.length;d++) {
      if (node.near[d]>=0) continue;
      const next=[node.pos[0]+steps[d][0],node.pos[1]+steps[d][1]], k=pointKey(next);
      if (!point(next) || atlas.wallSet.has(k) || atlas.spawns.has(k) || blocked.has(k) ||
          atlas.failedProbes.get(k)>=atlas.observedTurn || (!c.homeAllowed && c.exit && !distance(next,c.exit))) continue;
      const remaining=distance(next,destination);
      const cost=search.dist[id] + 1 + remaining + Math.min(4,node.stops)*0.1;
      if (cost>bestCost || (cost===bestCost && remaining>=bestRemaining)) continue;
      bestCost=cost;
      bestRemaining=remaining;
      best={id,role:'rally',reason:'Разведать недостающий участок маршрута к отметке'};
      if (id===start.i) {
        if (mouse.facing===directions[d] || (node.looked & (1<<d))) {
          best.probe=next;
          best.reason='Проверить один неизвестный шаг к отметке';
        } else best.facing=directions[d];
      }
    }
  }
  return best || {id:start.i,role:'rally',reason:wall ? 'В точке стена · доступной стороны пока не видно' :
    'Подход к отметке закрыт · перепроверить после нового наблюдения'};
}

// Rank reachable squares beside the leader/marker first. When the connection
// is unknown, choose a frontier seen by the team and look into the missing map.
function approach(c,start,destination,role,reason) {
  const {atlas,search,blocked,exit} = c;
  const ring = vicinity(atlas,destination);
  let best, bestCost = Infinity;
  for (const [id,radius] of ring) {
    if (!search.has(id) || (role !== 'rally' && radius === 0)) continue;
    const n = atlas.nodes[id];
    if (blocked.has(pointKey(n.pos)) || (exit && distance(n.pos,exit) === 0 && (role !== 'rally' || c.escort))) continue;
    const nearExit = role === 'escort' && exit && distance(n.pos,exit) < distance(destination,exit);
    const cost = radius * 8 + search.dist[id] + (nearExit ? 3 : 0);
    if (cost < bestCost) { best = {id,role,reason}; bestCost = cost; }
  }
  if (best) return best;
  for (let j=0; j<search.length; j++) {
    const id = search.queue[j], n = atlas.nodes[id];
    if (!n.unknown || blocked.has(pointKey(n.pos)) || (exit && distance(n.pos,exit) === 0)) continue;
    const frontier = opening(atlas,n,destination);
    if (!frontier) continue;
    const cost = frontier.remaining + 0.45*search.dist[id] + Math.min(8,n.stops);
    if (cost < bestCost) {
      bestCost = cost;
      best = {id,role,reason};
      if (id === start.i) best.facing = frontier.facing;
    }
  }
  return best || {id:start.i,role,reason:'Ожидать свободного подхода'};
}

function cargoGoal(c,mouse) {
  const {atlas,search,claimed,blocked,exit} = c;
  let bestCoin, bestBag, coinScore = -1, bagScore = -1;
  const freeSlots = (mouse.equipment?.belt ? 7 : 5) - coins(mouse);
  if (freeSlots <= 0) return null;
  for (let j=0; j<search.length; j++) {
    const id = search.queue[j], n = atlas.nodes[id], goods = n.goods;
    if (!(goods?.coins || goods?.bags) || claimed.has(id) || blocked.has(pointKey(n.pos)) ||
        (exit && distance(n.pos,exit) === 0)) continue;
    const age = atlas.observedTurn - goods.turn;
    const cost = (1 + search.dist[id] / (mouse.speed || 5)) * (1 + Math.max(0,age-1) * 0.12);
    if (goods.coins) {
      const score = Math.min(freeSlots,goods.coins) / cost;
      if (score > coinScore) {
        coinScore = score;
        bestCoin = {id,role:'collect',reason:'Забрать монеты и доставить их к выходу'};
      }
    } else if (1 / cost > bagScore) {
      bagScore = 1 / cost;
      bestBag = {id,role:'collect',reason:'Проверить мешок в поисках монет'};
    }
  }
  return bestCoin || bestBag || null;
}

function explore(c,mouse,start,allies,split=false) {
  const {atlas,search,claimed,blocked,exit} = c;
  const role = split ? 'split' : 'explore';
  let best, bestScore=-Infinity;
  for (let j=0;j<search.length;j++) {
    const id=search.queue[j], n=atlas.nodes[id];
    if (claimed.has(id) || blocked.has(pointKey(n.pos)) || (exit && !distance(n.pos,exit))) continue;
    const frontier=opening(atlas,n,n.pos);
    // At a new spawn every visible floor tile may still be inside the room.
    // Turn toward an unseen opening there until a route outside is visible.
    const spawn=atlas.spawnIds.has(id);
    if (spawn && (!atlas.spawnIds.has(start.i) || !frontier)) continue;
    if (!frontier && (n.stops || id === start.i)) continue;
    let score = (frontier ? 45 : 0) - (spawn ? 100 : 0) - search.dist[id]/(mouse.speed || 5) - Math.min(n.stops,6)*2;
    if (split && allies.length) {
      const separation=Math.min(...allies.map(p=>distance(p,n.pos)));
      score += Math.min(25,separation)*0.9;
    }
    if (score <= bestScore) continue;
    bestScore=score;
    best={id,role,reason:split ? 'Исследовать свой участок вдали от остальных мышей' :
      frontier ? 'Разведать край видимой области' : 'Проверить непосещённую клетку'};
    if (id === start.i && frontier) best.facing=frontier.facing;
  }
  return best || {id:start.i,role,reason:'Доступный участок обследован'};
}

function battleGoal(c,mouse,start,enemies) {
  const {atlas,search,blocked,exit}=c;
  let best, bestCost=Infinity;
  for (const rival of enemies) {
    if (!point(rival.position) || rival.hp <= 0 || rival.immunityTurns > 0 || rival.equipment?.armor) continue;
    const foe=atlas.points.get(pointKey(rival.position));
    if (!foe) continue;
    for (let d=0;d<4;d++) {
      const id=foe.near[d];
      if (id < 0 || !search.has(id)) continue;
      const candidate=atlas.nodes[id], fromFront=directions[d] === rival.facing;
      if (blocked.has(pointKey(candidate.pos)) || (exit && !distance(candidate.pos,exit))) continue;
      if (mouse.hp <= 50 && (fromFront || rival.hp > 30)) continue;
      const cost=search.dist[id] + (fromFront ? 5 : 0) + rival.hp/25;
      if (cost >= bestCost) continue;
      bestCost=cost;
      best={id,role:'fight',reason:'Занять позицию для рывка по видимому противнику'};
      if (id === start.i) best.facing=directions[(d+2)%4];
    }
  }
  return best;
}

function guardsFor(mice,orders,atlas) {
  const assignments = new Map();
  const carriers = mice.filter(m => coins(m) > 0);
  const available = new Set(mice.filter(m => {
    const o = orders.get(m.id);
    return !coins(m) && o.escort && !o.waypoint && !o.manual && !o.step && o.mode !== 'evacuate' && ['auto','coins'].includes(o.instruction);
  }));
  if (!available.size || !carriers.length) return assignments;
  // Prefer an escort in a known connecting corridor. A bounded reverse search
  // per carrier suffices to rank nearby candidates, even on a very large map.
  const known = new Map();
  if (atlas) for (const c of carriers) known.set(c.id,vicinity(atlas,c.position,20,true));
  // First send one guard per carrier, then a second if available. Leave the
  // other empty mice free to search for the next pile of coins.
  for (let pass = 0; pass < 2 && available.size; pass++) {
    const unguarded = new Set(carriers);
    while (available.size && unguarded.size) {
      let best = Infinity, guard, carrier;
      for (const m of available) for (const c of unguarded) {
        const id = atlas?.points.get(pointKey(m.position))?.i;
        const visibleRoute = known.get(c.id)?.get(id);
        const cost = visibleRoute ?? 21 + distance(m.position,c.position);
        if (cost < best) { best = cost; guard = m; carrier = c; }
      }
      assignments.set(guard.id,carrier);
      available.delete(guard);
      unguarded.delete(carrier);
    }
  }
  return assignments;
}

export function createTactics(arena,options,mice=arena.mice || [],atlas) {
  const orders = new Map();
  for (const m of mice) {
    const personal = ownEntry(options.mouseOrders,m.id) || {};
    const mode = modes.has(personal.mode) ? personal.mode : modes.has(options.mode) ? options.mode : 'balanced';
    const waypoint = point(personal.waypoint) ? personal.waypoint : point(options.waypoint) ? options.waypoint : null;
    const instruction = instructions.has(personal.command) ? personal.command : instructions.has(options.command) ? options.command : 'auto';
    orders.set(m.id,{mode,waypoint,instruction,escort:options.escort === true || mode === 'escort',manual:personal.manual === true,
      step:ownEntry(options.manualSteps,m.id)});
  }
  const guards = guardsFor(mice,orders,atlas);
  // Stable identity keeps the formation together as the group crosses a room.
  const leader = options.formation === true && mice.slice().sort((a,b) => coins(b)-coins(a) || String(a.id).localeCompare(String(b.id)))[0];
  const gathering = mice.filter(m=>orders.get(m.id).instruction === 'gather').sort((a,b)=>String(a.id).localeCompare(String(b.id)));
  const rendezvous = gathering.length===1 ? mice.find(m=>m !== gathering[0]) || gathering[0] : gathering[0];
  const ordered = mice.slice().sort((a,b) => {
    const priority = m => {
      const o = orders.get(m.id);
      if (o.step || o.manual) return 0;
      if (coins(m)) return 1;
      if (leader === m || rendezvous === m) return 2;
      return 3;
    };
    return priority(a)-priority(b) || coins(b)-coins(a) || (a.hp ?? 100)-(b.hp ?? 100);
  });
  const endpoints = new Map();
  const endpoint = mouse => endpoints.get(mouse.id) || mouse.position;
  return {
    ordered,
    allowRecall:!options.formation && ![...orders.values()].some(o => o.instruction !== 'auto' || o.escort || o.waypoint || o.step || o.manual || ['greedy','evacuate'].includes(o.mode)),
    forMouse:mouse => orders.get(mouse.id),
    remember(mouse,path) { endpoints.set(mouse.id,path.at(-1) || mouse.position); },
    manual(mouse,atlas,blocked) {
      const {step,manual} = orders.get(mouse.id);
      if (step === undefined && !manual) return null;
      const result = {cmd:{id:mouse.id},role:'manual',target:null,path:[],reason:'Ручное управление · ожидание шага'};
      if (step === undefined) return result;
      if (!point(step) || distance(step,[0,0]) !== 1) return {...result,reason:'Ручной шаг должен вести в соседнюю клетку'};
      const next = [mouse.position[0]+step[0],mouse.position[1]+step[1]];
      if (!point(next)) return {...result,reason:'Цель вне диапазона координат'};
      const dest = pointKey(next);
      if (atlas.wallSet.has(dest)) return {...result,reason:'Путь преграждает известная стена'};
      if (!atlas.spawns.has(pointKey(mouse.position)) && atlas.spawns.has(dest)) return {...result,reason:'Вход в стартовую зону закрыт'};
      if (blocked.has(dest)) return {...result,reason:'Конечная клетка ручного шага занята'};
      return {cmd:{id:mouse.id,path:[next]},target:next,path:[next],role:'manual',reason:'Шаг по команде капитана'};
    },
    attackEnemies(mouse,enemies) {
      const o = orders.get(mouse.id);
      if (o.waypoint || o.mode === 'evacuate' || ['escape','split','explore','gather'].includes(o.instruction) ||
          ((o.escort || o.instruction==='coins') && coins(mouse))) return [];
      const carrier = guards.get(mouse.id);
      if (carrier) return enemies.filter(e => point(e.position) &&
        Math.min(distance(e.position,carrier.position),distance(e.position,endpoint(carrier))) <= 5);
      if (o.instruction === 'fight') return enemies;
      if (o.escort || o.instruction === 'coins' || (leader && mouse !== leader)) return [];
      return enemies;
    },
    goal(c,mouse,start) {
      if (c.forced) return null;
      const o = orders.get(mouse.id);
      if (o.waypoint) return waypointGoal(c,mouse,start,o.waypoint);
      const carrier = guards.get(mouse.id);
      if (carrier) return approach(c,start,endpoint(carrier),'escort',`Прикрывать мышь ${carrier.id} с монетами`);
      if (o.instruction === 'gather' && rendezvous) return mouse === rendezvous ?
        {id:start.i,role:'gather',reason:'Ожидать отряд в точке сбора'} :
        approach(c,start,endpoint(rendezvous),'gather',`Собраться около мыши ${rendezvous.id}`);
      if (o.instruction === 'split' || o.instruction === 'explore') {
        const allies=mice.filter(m=>m!==mouse).map(endpoint).concat(c.pois);
        return explore(c,mouse,start,allies,o.instruction==='split');
      }
      if (o.instruction === 'fight') return battleGoal(c,mouse,start,arena.enemy || []) || explore(c,mouse,start,[]);
      if (o.instruction === 'coins') return cargoGoal(c,mouse) || explore(c,mouse,start,[]);
      if (leader && mouse !== leader && !coins(mouse)) return approach(c,start,endpoint(leader),'formation',`Держаться рядом с мышью ${leader.id}`);
      return o.escort && !coins(mouse) ? cargoGoal(c,mouse) || explore(c,mouse,start,[]) : null;
    }
  };
}
