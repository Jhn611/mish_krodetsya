import { directions, gearNames, gearLists, fieldOfView, makeMap, randomFromSeed, resolveEndpoints, shuffle } from './rules.mjs';

const gear = () => ({ cap: 0, armor: 0, boots: 0, belt: 0 });
const contents = () => ({ ...gear(), coins: 0, cheese: 0 });
const tally = () => ({ score: 0, evacuated: 0, banked: 0, lost: 0, kills: 0, steps: 0, expeditions: 0, penalty: 0 });
const unitSpeed = m => 5 + (m.equip.boots ? 2 : 0);
const facingFromStep = (delta, size) => delta === 1 ? 'right' : delta === -1 ? 'left' : delta === size ? 'down' : 'up';
const inRange = (x, a, b) => x >= a && x <= b;

/** Seeded training environment. arena() is the only observation for a controller.
 * inspect() is the spectator view and includes the true exit, loot and hidden traps.
 * step() accepts one squad command and advances exactly one turn. */
export function createSimulation({ seed = 42, maxTurns = 900 } = {}) {
  if (!Number.isInteger(maxTurns) || maxTurns < 1) throw new RangeError('maxTurns must be a positive integer');
  const random = randomFromSeed(seed), map = makeMap(random);
  const teams = Array.from({ length: 2 }, () => ({ mice: [], stats: tally(), loss: 0, nextSpawn: 1, spawnTurn: 1 }));
  const roundId = 'training-' + String(seed);
  const loot = new Map(), bags = new Map(), hidden = new Map(), balls = [];
  const events = [];
  let turn = 1, done = false, moves = [], trapEvents = [], ownObservation;
  const log = message => {
    events.push({ turn, message });
    if (events.length > 120) events.shift();
  };
  const units = () => teams.flatMap(t => t.mice);
  const living = () => units().filter(m => m.active);
  const coords = map.coords;
  const facingDelta = facing => directions[facing][0] + map.size * directions[facing][1];
  const zone = n => map.zoneAt[n] ?? -1;
  const roomOrder = shuffle([0,1,2,3], random);
  const vacantZone = (team, preferred) => {
    const taken = new Set(living().map(m => zone(m.at)));
    const free = roomOrder.filter(r => !taken.has(r));
    if (!free.length) return false;
    const r = free.includes(preferred) ? preferred : free[Math.floor(random() * free.length)];
    const cells = shuffle([...map.zones[r]], random);
    team.stats.expeditions++;
    team.loss = 0; team.spawnTurn = turn; team.nextSpawn = null;
    const side = teams.indexOf(team);
    team.mice = cells.slice(0,10).map((at, i) => ({
      id: (side ? 'r' : 'm') + team.stats.expeditions + '-' + String(i + 1).padStart(2, '0'),
      side, at, active: true, hp: 100, facing: 'up', cheese: 0, coins: 0, equip: gear(),
      dashAt: 0, protectedUntil: 0, escaped: false, path: []
    }));
    if (!side) log('Отряд вышел на старт · поход ' + team.stats.expeditions);
    return true;
  };

  function addResource(n, type, amount) {
    if (!loot.has(n)) loot.set(n, contents());
    loot.get(n)[type] += amount;
  }
  const sites = shuffle([...map.walkable], random);
  let resourceIndex = 0;
  for (const [type, count, quantity] of [['coins',65,3],['cheese',34,2],['boots',14,1],['armor',10,1],['belt',10,1],['cap',12,1]]) {
    for (let i=0; i<count; i++) addResource(sites[resourceIndex++],type,1 + Math.floor(random() * quantity));
  }
  const hazardSites = shuffle([...map.trapSites], random);
  for (let i = 0; i < Math.min(16, hazardSites.length); i++) hidden.set(hazardSites[i], { type: i % 3 ? 'hatch' : 'teleport', ready: 1 });
  for (const n of hazardSites.slice(16, 20)) {
    const vector = shuffle(Object.keys(directions), random).find(d => map.passable(n + facingDelta(d)));
    if (vector) balls.push({ at: n, facing: vector, ready: 1 });
  }
  vacantZone(teams[0], roomOrder[0]);
  vacantZone(teams[1], roomOrder[2]);

  function dto(m) {
    return { id: m.id, position: coords(m.at), hp: m.hp, facing: m.facing, speed: unitSpeed(m),
      dashCooldown: Math.max(0, m.dashAt - turn), immunityTurns: Math.max(0, m.protectedUntil - turn),
      pocket: { coins: m.coins, cheese: m.cheese }, equipment: { ...m.equip } };
  }
  const ballDto = b => ({ position: coords(b.at), type: 'ball', facing: b.facing, active: b.ready <= turn });
  function resources(seen) {
    const data = { coins: [], cheese: [], bags: [], boots: [], caps: [], belts: [], armors: [] };
    for (const [n, pile] of loot) {
      if (seen && !seen.has(n)) continue;
      const pos = coords(n);
      for (const k of ['coins','cheese']) if (pile[k]) data[k].push([...pos,pile[k]]);
      for (const k of gearNames) if (pile[k]) data[gearLists[k]].push(pos);
    }
    for (const n of bags.keys()) if (!seen || seen.has(n)) data.bags.push({ position: coords(n) });
    return data;
  }
  function observe(side) {
    const own = teams[side].mice.filter(m => m.active), other = teams[1-side].mice.filter(m => m.active);
    const occupied = new Set(living().map(m => m.at)), seen = new Set(), observers = new Map();
    for (const m of own) {
      const visible = fieldOfView(map, m, occupied);
      for (const n of visible) seen.add(n);
      for (const e of other) {
        if (!visible.has(e.at)) continue;
        if (!observers.has(e)) observers.set(e, []);
        observers.get(e).push(m.id);
      }
    }
    const cells = [], walls = [];
    for (const n of seen) (map.passable(n) ? cells : walls).push(coords(n));
    return { roundId, turnNo: turn, nextTurnIn: 1.5, mice: own.map(dto),
      enemy: [...observers].map(([m, seenBy]) => ({ ...dto(m), teamId: side ? 'team' : 'rival', seenBy })),
      cells, walls, ...resources(seen), traps: balls.filter(b => seen.has(b.at)).map(ballDto),
      moves: side ? [] : moves, trapEvents: side ? [] : trapEvents };
  }
  const arena = () => ownObservation ??= observe(0);

  // The local rival collects the nearest coins by shortest path, then cashes out.
  // It knows the layout of the training map and can only dash at a personally visible target.
  function rivalCommand(enemy) {
    const own = teams[1].mice.filter(m => m.active);
    if (!own.length) return [];
    const claimed = new Set(), endpoints = new Set(), result = [];
    for (const m of own) {
      if (m.cheese && m.hp <= 50) { result.push({ id:m.id, heal:1 }); endpoints.add(m.at); continue; }
      const adjacent = enemy.find(e => e.seenBy.includes(m.id) && map.index(...e.position) === m.at + facingDelta(m.facing) && !e.immunityTurns);
      if (adjacent && m.dashAt <= turn) {
        result.push({ id:m.id, target:adjacent.id, path:[adjacent.position] }); endpoints.add(m.at); continue;
      }
      const bank = m.coins >= 3 || turn + 10 > maxTurns;
      const prev = new Int32Array(map.terrain.length).fill(-1);
      const queue = [m.at];
      prev[m.at] = m.at;
      let target = m.at;
      for (let i = 0; i < queue.length; i++) {
        const n = queue[i];
        if ((bank && n === map.center) || (!bank && !claimed.has(n) && (loot.get(n)?.coins || bags.get(n)?.coins))) { target = n; break; }
        for (const k of map.neighbors[n]) {
          if (prev[k] >= 0 || (!bank && k === map.center)) continue;
          prev[k] = n; queue.push(k);
        }
      }
      claimed.add(target);
      const path = [];
      for (let n = target; n !== m.at; n = prev[n]) path.push(n);
      path.reverse(); path.length = Math.min(path.length, unitSpeed(m));
      while (path.length && endpoints.has(path.at(-1))) path.pop();
      endpoints.add(path.at(-1) ?? m.at);
      result.push({ id:m.id, path:path.map(coords) });
    }
    return result;
  }

  function validate(m, command, vision) {
    const a = { m, kind: 'wait', route: [], required: 0, steps: 0, reason: '', command };
    const invalid = (reason = 'invalid') => { a.reason = reason; return a; };
    const path = command.path ?? [];
    if (!Array.isArray(path)) return invalid();
    if (command.heal !== undefined) {
      if (path.length || command.facing || command.target || !Number.isInteger(command.heal) || !inRange(command.heal,1,m.cheese)) return invalid();
      a.kind = 'heal'; return a;
    }
    if (command.target || path.length) {
      let px = m.at % map.size, py = Math.floor(m.at / map.size);
      const numbers = [];
      for (const pair of path) {
        if (!Array.isArray(pair) || pair.length !== 2 || !Number.isInteger(pair[0]) || !Number.isInteger(pair[1]) ||
          Math.abs(pair[0] - px) + Math.abs(pair[1] - py) !== 1) return invalid();
        [px,py] = pair;
        // Sentinel indexes cannot wrap coordinates at a map edge.
        numbers.push(inRange(px,0,map.size-1) && inRange(py,0,map.size-1) ? map.index(px,py) : -1);
      }
      if (command.target) {
        const target = vision.find(e => e.id === command.target && e.seenBy.includes(m.id));
        if (!target || !path.length || m.dashAt > turn) return invalid();
        if (command.boost && !m.cheese) return invalid('noCheese');
        const targetCell = numbers.pop(), from = numbers.at(-1) ?? m.at;
        if (targetCell !== map.index(...target.position) || targetCell - from !== facingDelta(m.facing) ||
            numbers.length > (command.boost ? 11 : 8) + unitSpeed(m)-5) return invalid();
        a.kind = 'dash'; a.target = target.id;
      } else {
        if (numbers.length > unitSpeed(m)) return invalid();
        a.kind = 'move';
      }
      a.route = numbers; a.required = numbers.length;
    } else if (command.facing) {
      if (!Object.hasOwn(directions, command.facing)) return invalid();
      a.kind = 'turn';
    }
    return a;
  }
  function kill(m, reason) {
    if (!m.active) return;
    m.active = false; m.hp = 0;
    const team = teams[m.side];
    team.loss++; team.stats.lost++;
    const bag = bags.get(m.at) ?? contents();
    bag.coins += m.coins; bag.cheese += m.cheese;
    for (const k of gearNames) bag[k] += m.equip[k];
    bags.set(m.at, bag);
    if (!m.side) log(m.id + ' погибла · ' + reason);
  }
  function hazardHit(m, damage, reason) {
    if (m.equip.cap) { m.equip.cap = 0; return; }
    m.hp -= damage;
    if (m.hp <= 0) kill(m, reason);
  }
  function trigger(m, intent) {
    const t = hidden.get(m.at);
    if (!t || t.ready > turn) return;
    t.ready = turn + 6;
    if (!m.side) {
      trapEvents.push({ mouseId: m.id, position: coords(m.at), type: t.type });
      log(m.id + (t.type === 'hatch' ? ' попала в люк' : ' попала в телепорт'));
    }
    intent.reason = t.type === 'hatch' ? 'trap' : 'teleport';
    intent.interrupted = true;
    if (t.type === 'hatch') { hazardHit(m, 50, 'люк'); return; }
    const [x,y] = coords(m.at);
    const occupied = new Set(living().map(u => u.at));
    const sites = map.walkable.filter(n => {
      const [cx,cy] = coords(n);
      return !occupied.has(n) && (cx-x)**2 + (cy-y)**2 <= 100;
    });
    if (sites.length) { m.at = sites[Math.floor(random() * sites.length)]; m.path.push(m.at); }
  }
  function movePhase(all, intents, kind) {
    const routes = new Map(), selected = [];
    for (const m of all) {
      const a = intents.get(m);
      if (!m.active || a.kind !== kind || a.interrupted) continue;
      const route = [];
      let prev = m.at;
      for (const n of a.route) {
        if (!map.passable(n)) { a.reason = (n < 0 || map.terrain[n] === ' ') ? 'border' : 'wall'; break; }
        if (zone(n) >= 0 && zone(n) !== zone(prev)) { a.reason = 'spawn'; break; }
        route.push(n); prev = n;
        if (hidden.has(n) && hidden.get(n).ready <= turn) break;
      }
      routes.set(m,route); selected.push([m,route.length]);
    }
    resolveEndpoints(all.filter(m => m.active), routes);
    // Everyone reaches the resolved endpoint before teleport destinations are drawn.
    for (const [m, proposed] of selected) {
      const a = intents.get(m), route = routes.get(m);
      if (route.length < proposed) a.reason = 'collision';
      if (!route.length) continue;
      if (kind === 'move') m.facing = facingFromStep(route.at(-1) - (route.at(-2) ?? m.at), map.size);
      if (zone(m.at) >= 0 && zone(route.at(-1)) < 0) m.protectedUntil = turn + 6;
      m.at = route.at(-1);
      m.path.push(...route); a.steps += route.length; teams[m.side].stats.steps += route.length;
    }
    for (const [m] of selected) if (routes.get(m).length) trigger(m,intents.get(m));
  }
  function strike(all, intents) {
    const hits = new Map();
    for (const m of all) if (m.active && intents.get(m).kind === 'dash') m.protectedUntil = 0;
    for (const m of all) {
      const a = intents.get(m);
      if (!m.active || a.kind !== 'dash' || a.interrupted) continue;
      const target = all.find(v => v.id === a.target && v.active);
      if (!target || target.at !== m.at + facingDelta(m.facing) || target.protectedUntil > turn) continue;
      let damage = 30;
      const toward = facingDelta(m.facing), headed = facingDelta(target.facing);
      if (toward === headed) damage = 50;
      if (toward === -headed) damage = 20;
      if (!hits.has(target)) hits.set(target, []);
      hits.get(target).push({ side: m.side, damage });
    }
    for (const [v, attackers] of hits) {
      const dealt = [0,0];
      for (const hit of attackers) {
        if (v.equip.armor) { v.equip.armor = 0; continue; }
        dealt[hit.side] += hit.damage; v.hp -= hit.damage;
      }
      if (v.hp > 0) continue;
      kill(v, 'атака');
      if (dealt[0] !== dealt[1]) {
        const winner = teams[dealt[0] > dealt[1] ? 0 : 1];
        winner.stats.score++; winner.stats.kills++;
      }
    }
  }
  function roll(all) {
    const reverse = { up:'down', down:'up', right:'left', left:'right' };
    for (const b of balls) {
      const trail = new Set([b.at]);
      for (let k=0; k<4; k++) {
        let next = b.at + facingDelta(b.facing);
        if (!map.passable(next) || zone(next) >= 0) { b.facing = reverse[b.facing]; next = b.at + facingDelta(b.facing); }
        if (!map.passable(next) || zone(next) >= 0) break;
        b.at = next; trail.add(next);
      }
      if (b.ready > turn) continue;
      for (const m of all) {
        if (!m.active) continue;
        const contact = m.path.find(n => trail.has(n));
        if (contact === undefined) continue;
        if (!m.side) {
          trapEvents.push({ mouseId:m.id, position:coords(contact), type:'ball' });
          log(m.id + ' столкнулась с шаром');
        }
        hazardHit(m,75,'шар'); b.ready = turn+6;
      }
    }
  }
  function collect(m) {
    const piles = [loot, bags].filter(p => p.has(m.at));
    // All local gear of a given kind has the same value (one intact item).
    // Swapping two intact items therefore leaves the counts unchanged.
    for (const p of piles) {
      const inventory = p.get(m.at);
      for (const k of gearNames) if (inventory[k] && !m.equip[k]) { m.equip[k] = 1; inventory[k]--; }
    }
    for (const p of piles) {
      const inventory = p.get(m.at);
      for (const [k,capacity] of [['coins',5],['cheese',2]]) {
        const take = Math.min(inventory[k], capacity + 2 * Number(Boolean(m.equip.belt)) - m[k]);
        m[k] += take; inventory[k] -= take;
      }
      if (!Object.values(inventory).some(Boolean)) p.delete(m.at);
    }
  }
  function settle(team) {
    const penalty = Math.ceil(team.stats.score * team.loss / 200);
    team.stats.score -= penalty;
    team.stats.penalty += penalty;
    if (team === teams[0] && penalty) log('Штраф за потери · −' + penalty);
    team.loss = 0;
  }
  function step(payload = {}) {
    if (done) return arena();
    if (payload.roundId !== undefined && payload.roundId !== roundId || payload.turnNo !== undefined && payload.turnNo !== turn) {
      throw new Error('Команда для другого хода или раунда');
    }
    const playerCommands = payload.mice ?? [];
    if (!Array.isArray(playerCommands)) throw new TypeError('mice must be an array');
    const ownIds = new Set(teams[0].mice.filter(m => m.active).map(m => m.id)), requested = new Set();
    for (const c of playerCommands) {
      if (!ownIds.has(c?.id) || requested.has(c.id)) throw new Error('Неизвестный или повторяющийся ID мыши');
      requested.add(c.id);
    }
    const vision = arena().enemy, rivalVision = observe(1).enemy;
    const rival = rivalCommand(rivalVision);
    const all = living(), commands = new Map([...playerCommands,...rival].map(c => [c.id,c]));
    const recalled = Boolean(payload.recall && ownIds.size <= 3);
    const intents = new Map();
    moves = []; trapEvents = [];
    for (const m of all) {
      m.path = [m.at];
      const c = commands.get(m.id) ?? {};
      const a = validate(m, m.side === 0 && recalled ? {} : c, m.side ? rivalVision : vision);
      intents.set(m,a);
      if (a.kind === 'dash') { m.dashAt = turn + 4; if (c.boost) m.cheese--; }
    }
    for (const m of all) trigger(m,intents.get(m));
    for (const m of all) {
      if (m.active && zone(m.at) >= 0 && turn >= teams[m.side].spawnTurn + 10) {
        m.hp -= 10; if (m.hp <= 0) kill(m,'задержка на старте');
      }
    }
    for (const m of all) {
      if (!m.active) continue;
      const a = intents.get(m);
      if (a.kind === 'turn') m.facing = a.command.facing;
      if (a.kind === 'heal' && m.hp < 100) { m.cheese -= a.command.heal; m.hp = Math.min(100,m.hp+50*a.command.heal); }
    }
    movePhase(all,intents,'dash');
    strike(all,intents);
    if (recalled) for (const m of all) if (!m.side && m.active) {
      m.active = false; teams[0].loss++; teams[0].stats.lost++;
      intents.get(m).kind = 'recall'; intents.get(m).reason = 'recalled';
    }
    if (recalled && ownIds.size) log('Оставшиеся мыши отозваны');
    movePhase(all,intents,'move');
    roll(all);
    for (const m of all) {
      if (!m.active) continue;
      collect(m);
      if (m.at === map.center) {
        const s = teams[m.side].stats;
        s.evacuated++; s.banked += m.coins; s.score += 1+15*m.coins;
        m.active = false; m.escaped = true;
        if (!m.side) log(m.id + ' эвакуирована · +' + (1+15*m.coins));
      }
    }
    for (const m of all) if (!m.side && (requested.has(m.id) || recalled)) {
      const a = intents.get(m), reason = m.hp === 0 ? 'dead' : a.reason;
      moves.push({ mouseId:m.id, action:a.kind, alive:!!(m.active || m.escaped), completed:!reason, reason,
        requested:a.required, steps:a.steps, facing:m.facing, position:coords(m.at) });
    }
    done = turn >= maxTurns;
    for (const t of teams) {
      if (t.nextSpawn === null && !t.mice.some(m => m.active)) { settle(t); t.nextSpawn = turn+6; }
      else if (done && t.loss) settle(t);
    }
    if (!done) {
      if (turn % 2 === 0 && loot.size < 155) {
        const n = sites[Math.floor(random()*sites.length)], roll = random();
        const type = roll < .66 ? 'coins' : roll < .84 ? 'cheese' : gearNames[Math.floor(random()*4)];
        addResource(n,type,type === 'coins' ? 1+Math.floor(random()*3) : 1);
      }
      turn++;
      for (const t of teams) if (t.nextSpawn !== null && t.nextSpawn <= turn) vacantZone(t);
    } else log('Раунд завершён · ' + teams[0].stats.score + ' очк.');
    ownObservation = undefined;
    return arena();
  }
  const terrain = Array.from({ length:map.size }, (_,y) => map.terrain.slice(y*map.size,(y+1)*map.size).join(''));
  function inspect() {
    return { seed, width:map.size, height:map.size, center:coords(map.center), terrain, done, turnNo:turn, maxTurns,
      mice:teams[0].mice.filter(m => m.active).map(dto), enemy:teams[1].mice.filter(m => m.active).map(dto),
      ...resources(null), traps:balls.map(ballDto), hiddenTraps:[...hidden].map(([n,t])=>({position:coords(n),type:t.type,active:t.ready<=turn})),
      stats:{ ...teams[0].stats, turn, maxTurns }, events:[...events] };
  }
  return { arena, inspect, step, get done() { return done; } };
}
