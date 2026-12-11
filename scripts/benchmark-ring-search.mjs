import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fieldOfView, randomFromSeed, resolveEndpoints } from '../game/rules.mjs';

// Navigation only. Each seed hides one inward passage among thirteen branches.
// Usage: node scripts/benchmark-ring-search.mjs [planner.mjs] [turns] [seed ...]
const [moduleFile, turnArgument = '180', ...seedArguments] = process.argv.slice(2);
const turns = Number(turnArgument);
const seeds = seedArguments.length ? seedArguments.map(Number) : [7, 11, 42, 97];
if (!Number.isSafeInteger(turns) || turns < 1 || !seeds.every(Number.isSafeInteger))
  throw new Error('Expected a positive turn count and integer seeds.');
const plannerUrl = moduleFile ? pathToFileURL(resolve(moduleFile)) : new URL('../game/strategy.mjs', import.meta.url);
const { createPlanner } = await import(plannerUrl);
const size = 1024, middle = 480, outer = 360, inner = 190, spawnY = middle + outer + 14;
const index = (x, y) => y * size + x;
const coords = n => [n % size, Math.floor(n / size)];
const deltas = [1, -1, size, -size], facings = ['right', 'left', 'down', 'up'];

function layout(seed) {
  const random = randomFromSeed(seed), floor = new Set(), room = new Set();
  function line(x, y, endX, endY) {
    const dx = Math.sign(endX - x), dy = Math.sign(endY - y);
    if (dx && dy) throw new Error('Only orthogonal corridors can be drawn.');
    for (;;) {
      floor.add(index(x, y));
      if (x === endX && y === endY) return;
      x += dx;
      y += dy;
    }
  }
  for (const radius of [outer, inner]) {
    let lastX = middle, lastY = middle + radius;
    for (let i = 1; i <= 3600; i++) {
      const angle = Math.PI * i / 1800;
      const x = middle + Math.round(radius * Math.sin(angle));
      const y = middle + Math.round(radius * Math.cos(angle));
      line(lastX, lastY, x, lastY);
      line(x, lastY, x, y);
      lastX = x;
      lastY = y;
    }
  }
  for (let y = spawnY + 1; y <= spawnY + 3; y++) for (let x = middle - 2; x <= middle + 2; x++) {
    room.add(index(x, y));
    floor.add(index(x, y));
  }
  line(middle, spawnY + 1, middle, middle + outer);
  const offsets = Array.from({ length: 13 }, (_, i) => 24 * (i - 6));
  const through = Math.floor(random() * offsets.length);
  offsets.forEach((offset, i) => {
    const x = middle + offset, y = middle + Math.round(Math.sqrt(outer ** 2 - offset ** 2));
    const bendY = y - 24 - Math.floor(random() * 39);
    const sign = Math.round(random()) ? 1 : -1;
    const bendX = x + sign * (7 + Math.floor(random() * 6));
    line(x, y + 1, x, bendY);
    line(x, bendY, bendX, bendY);
    const endY = i === through ? middle + Math.round(Math.sqrt(inner ** 2 - (bendX - middle) ** 2)) :
      bendY + 8 + Math.floor(random() * 16);
    line(bendX, bendY, bendX, endY);
  });
  line(middle, middle + inner, middle, middle);
  return { size, index, coords, passable: n => floor.has(n), room };
}

function run(seed, count) {
  const map = layout(seed);
  // A prior expedition saw three spawn sites. This gives the planner bearings
  // without revealing a floor cell, the exit, branch locations or the radii.
  const roundId = 'ring-search';
  const spawnSites = [[middle, spawnY + 2], [middle - outer - 16, middle], [middle + outer + 16, middle]];
  const planner = createPlanner({ roundId, turnNo: 1, known: { spawnSites } });
  const players = Array.from(map.room).slice(0, count).map((at, i) => ({
    at, id: 'm' + i, hp: 100, facing: 'up', speed: 5, immunityTurns: 0, pocket: {}, equipment: {}
  }));
  const reachedOuter = new Set(), reachedInner = new Set();
  let moves = [], firstOuter = null, firstInner = null, firstCenter = null, escaped = 0;
  for (let turn = 1; turn <= turns && players.length; turn++) {
    const occupied = new Set(players.map(m => m.at)), seen = new Set(), cells = [], walls = [];
    for (const m of players) for (const n of fieldOfView(map, m, occupied)) seen.add(n);
    for (const n of seen) (map.passable(n) ? cells : walls).push(coords(n));
    const mice = players.map(({ at, ...m }) => ({ ...m, position: coords(at) }));
    const { command } = planner.plan({ roundId, turnNo: turn, mice, cells, walls, moves, enemy: [] },
      { mode: 'evacuate', turnLimit: 900 });
    // The observation window follows only the starting expedition.
    if (command.recall && players.length <= 3) break;
    const orders = new Map(command.mice.map(c => [c.id, c]));
    const routes = new Map(), proposed = new Map(), reasons = new Map();
    for (const m of players) {
      let last = m.at;
      const route = [];
      for (const p of orders.get(m.id)?.path || []) {
        const n = index(...p);
        if (!deltas.includes(n - last)) throw new Error('Nonadjacent route submitted.');
        if (!map.passable(n)) { reasons.set(m, 'wall'); break; }
        if (map.room.has(n) && !map.room.has(last)) { reasons.set(m, 'spawn'); break; }
        route.push(n);
        last = n;
      }
      routes.set(m, route);
      proposed.set(m, route.length);
    }
    resolveEndpoints(players, routes);
    moves = [];
    for (const m of players) {
      const order = orders.get(m.id), route = routes.get(m), inside = map.room.has(m.at);
      if (inside && turn > 10) m.hp -= 10;
      m.immunityTurns = Math.max(0, m.immunityTurns - 1);
      if (m.hp > 0 && route.length) {
        m.facing = facings[deltas.indexOf(route.at(-1) - (route.at(-2) ?? m.at))];
        m.at = route.at(-1);
        if (inside && !map.room.has(m.at)) m.immunityTurns = 5;
      } else if (m.hp > 0 && order?.facing) m.facing = order.facing;
      const [x, y] = coords(m.at), r = Math.hypot(x - middle, y - middle);
      if (m.hp > 0 && r <= outer + Math.SQRT1_2) { reachedOuter.add(m.id); firstOuter ??= turn; }
      if (m.hp > 0 && r <= inner + Math.SQRT1_2) { reachedInner.add(m.id); firstInner ??= turn; }
      if (m.hp > 0 && !r) { escaped++; firstCenter ??= turn; }
      moves.push({ mouseId: m.id, action: order?.path ? 'move' : order?.facing ? 'turn' : 'wait',
        position: [x, y], facing: m.facing, requested: order?.path?.length || 0, steps: route.length,
        alive: m.hp > 0, reason: m.hp <= 0 ? 'dead' : route.length < proposed.get(m) ? 'collision' : reasons.get(m) });
    }
    for (let i = players.length - 1; i >= 0; i--)
      if (players[i].hp <= 0 || players[i].at === index(middle, middle)) players.splice(i, 1);
  }
  return { seed, count, outer: reachedOuter.size, inner: reachedInner.size, escaped, firstOuter, firstInner, firstCenter };
}

const rows = [5, 10].flatMap(count => seeds.map(seed => run(seed, count)));
const sum = key => rows.reduce((total, row) => total + row[key], 0);
console.log(JSON.stringify({ turns, rows, totals: { mice: sum('count'), outer: sum('outer'), inner: sum('inner'), escaped: sum('escaped') } }));
