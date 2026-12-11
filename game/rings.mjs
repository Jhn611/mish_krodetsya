import { spawnCenter } from './evacuation.mjs';

const tau = 2 * Math.PI;
const key = ([x, y]) => x + ',' + y;
const point = p => Array.isArray(p) && p.length >= 2 && p.slice(0, 2).every(Number.isSafeInteger);
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const gridDistance = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};

// Call on the first observation of an expedition. A compact, fresh, empty
// squad facing up matches the starting formation in the rules.
export function observeSpawn(sites, arena) {
  const mice = arena.mice || [];
  if (mice.length < 3 || !mice.every(m => point(m.position) && m.hp === 100 && !m.immunityTurns &&
      m.facing === 'up' && !m.pocket?.coins && !m.pocket?.cheese && !Object.values(m.equipment || {}).some(Boolean)) ||
      mice.some(m => gridDistance(m.position, mice[0].position) > 9)) return null;
  const center = [0, 1].map(i => Math.round(mice.reduce((sum, m) => sum + m.position[i], 0) / mice.length));
  if (!sites.some(site => gridDistance(center, site) <= 9)) sites.push(center);
  return center;
}

const compass = Array.from({ length: 20 }, (_, i) => [Math.cos(i * tau / 20), Math.sin(i * tau / 20)]);

// Extreme surveyed floor cells yield a candidate, never proof of a circular
// corridor. Check it independently against passability around the circumference.
function corridorCenter(cells) {
  if (cells.length < 48) return null;
  const extremes = new Map();
  for (const [dx, dy] of compass) {
    let furthest = null, max = -Infinity;
    for (const p of cells) {
      const projection = p[0] * dx + p[1] * dy;
      if (projection > max) { max = projection; furthest = p; }
    }
    extremes.set(key(furthest), furthest);
  }
  return extremes.size >= 8 ? spawnCenter([...extremes.values()]) : null;
}

function radialSurvey(center, cells, walls) {
  const floor = new Set(cells.map(key)), solid = new Set(walls.map(key));
  const radii = new Map();
  for (const p of cells) {
    const r = Math.round(distance(p, center));
    if (r >= 4) radii.set(r, 1 + (radii.get(r) || 0));
  }
  // A floor-filled room and a short tangent both look round from a handful
  // of bearings. Require a continuous arc and a contrast with both flanks.
  function arc(radius) {
    const count = Math.min(256, Math.ceil(tau * radius));
    const flank = Math.max(2, Math.min(6, Math.round(radius * 0.035)));
    let seenFloor = 0, seenWall = 0;
    const flankFloor = [0, 0], flankWall = [0, 0];
    let firstRun = 0, run = 0, longest = 0, inFirst = true;
    for (let i = 0; i < count; i++) {
      const a = (i + 0.5) * tau / count, dx = Math.cos(a), dy = Math.sin(a);
      const at = r => Math.round(center[0] + r * dx) + ',' + Math.round(center[1] + r * dy);
      const k = at(radius);
      if (floor.has(k)) {
        seenFloor++;
        longest = Math.max(longest, ++run);
        if (inFirst) firstRun++;
      } else {
        if (solid.has(k)) seenWall++;
        inFirst = false;
        run = 0;
      }
      for (let side = 0; side < 2; side++) {
        const sample = at(radius + (side ? flank : -flank));
        if (floor.has(sample)) flankFloor[side]++;
        else if (solid.has(sample)) flankWall[side]++;
      }
    }
    longest = Math.min(count, Math.max(longest, firstRun + run));
    if (seenFloor < count * 0.23 || longest < count * 0.10 || seenWall > seenFloor * 0.10) return null;
    for (let side = 0; side < 2; side++) {
      if (flankFloor[side] > seenFloor * 0.84 && flankWall[side] < Math.max(3, seenWall * 2, seenFloor * 0.12)) return null;
    }
    const contrast = 1 - (flankFloor[0] + flankFloor[1]) / (2 * seenFloor);
    return { radius, coverage: seenFloor / count, score: (seenFloor - 2 * seenWall) / count + contrast * 0.4 };
  }
  function candidates(min, max) {
    return [...radii].filter(([r]) => r >= min && r <= max)
      .sort(([r1, n1], [r2, n2]) => n2 / r2 - n1 / r1).slice(0, 16)
      .map(([r]) => arc(r)).filter(Boolean).sort((a, b) => b.score - a.score);
  }
  return { candidates, radii };
}

const ring = (radius, observed = false) => ({ radius: Math.round(radius * 10) / 10, source: observed ? 'corridor' : 'estimate' });

export function estimateRings({ spawnSites = [], exit = null, cells = [], walls = [] } = {}) {
  let center = point(exit) ? exit : spawnCenter(spawnSites);
  let centerSource = point(exit) ? 'exit' : 'spawns';
  if (!center) {
    center = corridorCenter(cells);
    centerSource = 'corridors';
  }
  if (!center) return null;
  const survey = radialSurvey(center, cells, walls);
  const rim = spawnSites.length ? median(spawnSites.map(p => distance(p, center))) : null;
  if (rim >= 8) {
    const outer = survey.candidates(rim * 0.74, rim * 1.05)[0];
    const inner = survey.candidates(rim * 0.35, rim * 0.64)[0];
    if (centerSource === 'corridors' && (!outer || outer.coverage < 0.5)) return null;
    return { center, centerSource, outer: ring(outer?.radius ?? rim, !!outer), inner: ring(inner?.radius ?? rim / 2, !!inner) };
  }
  // Exit alone supplies a center, not a scale. A single arc might be either
  // ring. Identify the pair only with separate, well-covered concentric arcs.
  const ranked = [...survey.radii].sort(([r1, n1], [r2, n2]) => n2 / r2 - n1 / r1);
  for (const [r] of ranked.slice(0, 12)) {
    const outer = survey.candidates(r, r)[0];
    if (!outer || outer.coverage < 0.5) continue;
    const inner = survey.candidates(r * 0.38, r * 0.66).find(a => a.coverage >= 0.5);
    if (inner) return { center, centerSource, outer: ring(r, true), inner: ring(inner.radius, true) };
  }
  return null;
}

// Explore an increasingly large map without rescanning every known tile per
// game tick. Capturing a new spawn or a confirmed exit always updates at once.
export function createRingEstimator() {
  let signature, previousSize = 0, result = null;
  return data => {
    const size = (data.cells?.length || 0) + (data.walls?.length || 0);
    const next = JSON.stringify([data.exit ?? null, data.spawnSites || []]);
    if (next !== signature || size < previousSize || size - previousSize >= Math.max(16, Math.min(384, previousSize * 0.08))) {
      result = estimateRings(data);
      previousSize = size;
      signature = next;
    }
    return result;
  };
}
