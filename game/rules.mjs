// Геометрия учебной арены. Сервер не публикует алгоритм генерации лабиринта.
export const directions = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] };
export const gearNames = ['cap', 'armor', 'boots', 'belt'];
export const gearLists = { cap: 'caps', armor: 'armors', boots: 'boots', belt: 'belts' };

export function randomFromSeed(seed) {
  let value = 2166136261;
  for (const char of String(seed)) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return () => {
    value = (value + 0x6D2B79F5) | 0;
    let n = Math.imul(value ^ (value >>> 15), 1 | value);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(array, random) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

export function makeMap(random) {
  const size = 55, mid = 27, radius = 25;
  const index = (x, y) => y * size + x;
  const coords = n => [n % size, Math.floor(n / size)];
  const inside = (x, y) => (x - mid) ** 2 + (y - mid) ** 2 <= radius ** 2;
  const terrain = Array.from({ length: size * size }, (_, i) => inside(...coords(i)) ? '#' : ' ');
  const center = index(mid, mid), stack = [center], visited = new Set(stack);
  const deltas = [-size, 1, size, -1];
  terrain[center] = '.';
  while (stack.length) {
    const current = stack.at(-1);
    const candidates = deltas.filter(d => terrain[current + d * 2] === '#' && !visited.has(current + d * 2));
    if (!candidates.length) { stack.pop(); continue; }
    const d = candidates[Math.floor(random() * candidates.length)];
    terrain[current + d] = terrain[current + 2 * d] = '.';
    visited.add(current + d * 2);
    stack.push(current + d * 2);
  }
  // Two closed corridors, rasterized with connected orthogonal steps.
  for (const r of [12, 21]) {
    let y = mid;
    for (let a = 1; a <= 360; a++) {
      const angle = a * Math.PI / 180;
      const nextX = mid + Math.round(r * Math.cos(angle)), nextY = mid + Math.round(r * Math.sin(angle));
      terrain[index(nextX, y)] = terrain[index(nextX, nextY)] = '.';
      y = nextY;
    }
  }
  const zones = [], zoneAt = new Int8Array(terrain.length).fill(-1);
  for (const [dx, dy] of Object.values(directions)) {
    const room = [];
    for (let side = -2; side <= 2; side++) {
      for (let depth = 0; depth < 4; depth++) {
        const n = index(mid + dx * (24 - depth) - dy * side, mid + dy * (24 - depth) + dx * side);
        if (depth === 3) { terrain[n] = '.'; continue; }
        terrain[n] = 'S';
        zoneAt[n] = zones.length;
        room.push(n);
      }
    }
    zones.push(room);
  }
  terrain[center] = 'E';
  const passable = n => terrain[n] === '.' || terrain[n] === 'S' || terrain[n] === 'E';
  // Carving a one-way spawn can isolate small pockets behind it. Keep the
  // connected maze that any team can reach from the central exit.
  const connected = new Set([center]), component = [center];
  for (let i = 0; i < component.length; i++) for (const d of deltas) {
    const n = component[i] + d;
    if (passable(n) && zoneAt[n] < 0 && !connected.has(n)) { connected.add(n); component.push(n); }
  }
  for (let n = 0; n < terrain.length; n++) if (terrain[n] === '.' && !connected.has(n)) terrain[n] = '#';
  const walkable = [], neighbors = Array.from({ length: terrain.length }, () => []);
  for (let n = 0; n < terrain.length; n++) {
    if (!passable(n)) continue;
    if (terrain[n] === '.') walkable.push(n);
    neighbors[n] = deltas.map(d => n + d).filter(k => passable(k) && (zoneAt[k] < 0 || zoneAt[k] === zoneAt[n]));
  }
  // Keep traps outside the safe area of *every* spawn, measured by shortest walk.
  const distance = new Int16Array(terrain.length).fill(-1);
  const queue = zones.flat();
  for (const n of queue) distance[n] = 0;
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    for (const k of neighbors[p]) {
      if (distance[k] !== -1) continue;
      distance[k] = distance[p] + 1;
      queue.push(k);
    }
  }
  return { size, center, index, coords, terrain, passable, deltas, walkable, neighbors, zones, zoneAt,
    trapSites: walkable.filter(n => distance[n] > 19) };
}

// Symmetric octant shadowcasting. First opaque cell is visible. Sector edges
// and corner peeking are a local approximation of the jury server's rasterizer.
const transforms = [[1,0,0,1],[0,1,1,0],[0,-1,1,0],[-1,0,0,1],
  [-1,0,0,-1],[0,-1,-1,0],[0,1,-1,0],[1,0,0,-1]];

export function fieldOfView(map, mouse, occupied) {
  const result = new Set([mouse.at]);
  const [dx, dy] = directions[mouse.facing], [ox, oy] = map.coords(mouse.at);
  function scan(cx, cy, row, start, end, transform) {
    if (start < end) return;
    const [xx, xy, yx, yy] = transform;
    let nextStart = start;
    for (let distance = row; distance < map.size; distance++) {
      let blocked = false;
      for (let col = -distance; col <= 0; col++) {
        const left = (col - 0.5) / (-distance + 0.5), right = (col + 0.5) / (-distance - 0.5);
        if (right > start) continue;
        if (end > left) break;
        const x = cx + col * xx - distance * xy, y = cy + col * yx - distance * yy;
        const n = map.index(x, y), inBounds = x >= 0 && y >= 0 && x < map.size && y < map.size;
        if (inBounds && (x-ox)*dx + (y-oy)*dy >= 0) result.add(n);
        const opaque = !inBounds || !map.passable(n) || occupied.has(n);
        if (blocked) {
          if (opaque) nextStart = right;
          else { blocked = false; start = nextStart; }
        } else if (opaque) {
          blocked = true;
          scan(cx, cy, distance + 1, start, left, transform);
          nextStart = right;
        }
      }
      if (blocked) break;
    }
  }
  const cast = (x, y) => {
    for (const t of transforms) scan(x, y, 1, 1, 0, t);
  };
  cast(ox, oy);
  const ahead = map.index(ox+dx, oy+dy);
  if (map.passable(ahead) && !occupied.has(ahead)) {
    const wallEnds = [-1,1].some(side =>
      !map.passable(map.index(ox-side*dy, oy+side*dx)) &&
      map.passable(map.index(ox+dx-side*dy, oy+dy+side*dx)));
    if (wallEnds) cast(ox+dx, oy+dy);
  }
  return result;
}

// Resolve all endpoint contests together before touching anyone's position.
export function resolveEndpoints(mice, routes) {
  for (;;) {
    const groups = new Map();
    for (const mouse of mice) {
      const path = routes.get(mouse);
      const end = path?.at(-1) ?? mouse.at;
      if (!groups.has(end)) groups.set(end, []);
      groups.get(end).push(path);
    }
    let changed = false;
    for (const paths of groups.values()) {
      if (paths.length < 2) continue;
      const shortest = Math.min(...paths.map(p => p?.length ?? 0));
      const tied = paths.filter(p => (p?.length ?? 0) === shortest).length > 1;
      for (const p of paths) {
        if (p?.length && (tied || p.length > shortest)) { p.pop(); changed = true; }
      }
    }
    if (!changed) return;
  }
}
