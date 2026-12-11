import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateRings, createRingEstimator, observeSpawn } from '../game/rings.mjs';

const center = [-135, 310];
function arc(radius, degrees = 360) {
  const points = new Map();
  for (let d = 0; d < degrees; d += 0.25) {
    const a = d * Math.PI / 180;
    const p = [Math.round(center[0] + radius * Math.cos(a)), Math.round(center[1] + radius * Math.sin(a))];
    points.set(p.join(','), p);
  }
  return [...points.values()];
}

test('record fresh spawns once, retain negative coordinates and reject a group already playing', () => {
  const spawnSites = [], mice = [11, 12, 13].map(y => ({position: [-40, y], hp: 100, facing: 'up'}));
  assert.deepEqual(observeSpawn(spawnSites, {mice}), [-40, 12]);
  assert.deepEqual(observeSpawn(spawnSites, {mice}), [-40, 12]);
  assert.deepEqual(spawnSites, [[-40, 12]]);
  assert.equal(observeSpawn(spawnSites, {mice: [mice[0], {...mice[1], hp: 85}, mice[2]]}), null);
});

test('one spawn alone, an exit alone and collinear spawn samples cannot establish both rings', () => {
  assert.equal(estimateRings({spawnSites: [[-40, 12]]}), null);
  assert.equal(estimateRings({exit: center}), null);
  assert.equal(estimateRings({spawnSites: [[4, 10], [14, 11], [24, 10]]}), null);
});

test('the exit and one spawn establish a scale immediately, and three well-spaced starts locate the center', () => {
  const sites = [[-75, 310], [-135, 250], [-195, 310]];
  const estimate = createRingEstimator();
  assert.equal(estimate({spawnSites: [sites[0]]}), null);
  const exact = estimate({exit: center, spawnSites: [sites[0]]});
  assert.deepEqual(exact, {center, centerSource: 'exit', outer: {radius: 60, source: 'estimate'},
    inner: {radius: 30, source: 'estimate'}});
  assert.deepEqual(estimate({spawnSites: sites}), {...exact, centerSource: 'spawns'});
});

test('two observed, concentric corridors can identify the rings without spawn samples or an exit', () => {
  const outer = arc(60), inner = arc(30);
  const result = estimateRings({cells: [...outer, ...inner]});
  assert.deepEqual(result, {center, centerSource: 'corridors', outer: {radius: 60, source: 'corridor'},
    inner: {radius: 30, source: 'corridor'}});
  assert.equal(estimateRings({exit: center, cells: outer}), null);
  const atRim = estimateRings({cells: outer, spawnSites: [[-73, 310]]});
  assert.equal(atRim.outer.source, 'corridor');
  assert.equal(atRim.inner.source, 'estimate');
});

test('short arcs, sparse samples and a round room do not become measured corridors', () => {
  const sparse = [...arc(60, 36), ...arc(30, 36)];
  assert.equal(estimateRings({cells: sparse}), null);
  assert.equal(estimateRings({exit: center, cells: sparse}), null);
  const room = [];
  for (let x = -40; x <= 40; x++)
    for (let y = -40; y <= 40; y++)
      if (Math.hypot(x, y) <= 40) room.push([x, y]);
  assert.equal(estimateRings({cells: room}), null);
  const result = estimateRings({exit: [0, 0], spawnSites: [[40, 0]], cells: room});
  assert.equal(result.outer.source, 'estimate');
  assert.equal(result.inner.source, 'estimate');
});
