import test from 'node:test';
import assert from 'node:assert/strict';
import { createSimulation } from '../game/simulator.mjs';
import { makeMap, randomFromSeed, resolveEndpoints } from '../game/rules.mjs';

test('every spawn reaches the exit, the loot cells and the safe side of each trap', () => {
  for (const seed of [1, 2, 7, 41]) {
    const map = makeMap(randomFromSeed(seed));
    for (const room of map.zones) {
      const queue = [...room], distances = new Map(room.map(n => [n, 0]));
      for (let i = 0; i < queue.length; i++) {
        const p = queue[i];
        for (const n of map.neighbors[p]) {
          if (distances.has(n)) continue;
          distances.set(n, distances.get(p) + 1);
          queue.push(n);
        }
      }
      assert.ok(distances.has(map.center));
      assert.ok(map.walkable.every(n => distances.has(n)));
      assert.ok(map.trapSites.every(n => distances.get(n) > 19));
    }
  }
});

test('simultaneous endpoint contests, stationary mice, chain reactions and swaps', () => {
  function endpoints(starts, paths) {
    const mice = starts.map(at => ({ at }));
    const routes = new Map(mice.map((m,i) => [m, paths[i]]));
    resolveEndpoints(mice, routes);
    return mice.map(m => routes.get(m).at(-1) ?? m.at);
  }
  assert.deepEqual(endpoints([0,2,3], [[1],[1],[2]]), [0,2,3]);
  assert.deepEqual(endpoints([1,5], [[2],[4,3,2]]), [2,3]);
  assert.deepEqual(endpoints([1,3], [[2,3],[]]), [2,3]);
  assert.deepEqual(endpoints([1,2], [[2],[1]]), [2,1]);
});

test('waiting on spawn, stale and invalid commands, five full respawn turns, seeded replay', () => {
  const sim = createSimulation({ seed: 3, maxTurns: 27 });
  let arena = sim.arena();
  assert.equal(arena.mice.length, 10);
  assert.throws(() => sim.step({ turnNo: 2 }));
  const { id, position: [x,y] } = arena.mice[0];
  arena = sim.step({ mice: [{ id, path: [[x+1,y+1]] }] });
  assert.equal(arena.moves[0].reason, 'invalid');
  assert.deepEqual(arena.mice[0].position, [x,y]);
  while (arena.turnNo < 11) arena = sim.step();
  assert.equal(arena.mice[0].hp, 100);
  arena = sim.step();
  assert.equal(arena.mice[0].hp, 90);
  while (arena.turnNo < 21) arena = sim.step();
  while (arena.turnNo < 26) { assert.equal(arena.mice.length, 0); arena = sim.step(); }
  assert.equal(arena.mice.length, 10);
  assert.ok(arena.mice.every(m => m.id !== id));
  while (!sim.done) sim.step();
  const replay = createSimulation({ seed: 3, maxTurns: 27 });
  while (!replay.done) replay.step();
  assert.deepEqual(sim.inspect(), replay.inspect());
  assert.equal(sim.inspect().stats.turn, 27);
});

test('pickups happen at the endpoint, spawn cannot be re-entered and immunity expires', () => {
  const start = () => createSimulation({ seed: 1, maxTurns: 10 });
  const short = start(), long = start(), id = 'm1-01';
  assert.deepEqual(short.inspect().coins.find(([x,y]) => x === 48 && y === 28), [48,28,2]);
  const stop = short.step({ mice: [{ id, path: [[48,28]] }] }).mice[0];
  const pass = long.step({ mice: [{ id, path: [[48,28],[48,27]] }] }).mice[0];
  assert.equal(stop.pocket.coins, 2);
  assert.equal(pass.pocket.coins, 0);
  assert.ok(long.inspect().coins.some(([x,y]) => x === 48 && y === 28));
  assert.equal(stop.immunityTurns, 5);
  const blocked = short.step({ mice: [{ id, path: [[49,28]] }] });
  assert.equal(blocked.moves[0].reason, 'spawn');
  assert.deepEqual(blocked.mice[0].position, [48,28]);
  while (short.arena().turnNo < 7) short.step();
  assert.equal(short.arena().mice[0].immunityTurns, 0);
});

test('a ball hits a crossing path even when the final positions differ', () => {
  const sim = createSimulation({ seed: 1, maxTurns: 10 }), id = 'm1-01';
  const routes = [
    [[49,29],[48,29],[48,30],[48,31],[47,31]],
    [[46,31],[45,31],[44,31],[43,31],[43,30]],
    [[43,29],[43,28],[43,27],[42,27],[41,27]],
    [[40,27],[39,27],[39,26],[39,25],[39,24]],
    [[39,23],[38,23],[38,22],[38,21],[39,21]],
    [[38,21],[38,22],[38,23]],
  ];
  for (const path of routes) sim.step({ mice: [{ id, path }] });
  const arena = sim.arena(), mouse = arena.mice.find(m => m.id === id);
  assert.deepEqual(arena.trapEvents, [{ mouseId: id, position: [39,21], type: 'ball' }]);
  assert.equal(mouse.hp, 25);
  assert.deepEqual(mouse.position, [38,23]);
  assert.ok(sim.inspect().traps.every(b => String(b.position) !== String(mouse.position)));
});

test('banking credits coins immediately and the final penalty counts only mice already lost', () => {
  const routes = [
    [[50,29],[49,29],[48,29]],
    [[48,30],[48,31],[47,31],[47,32],[47,33]],
    [[47,34],[47,35],[46,35],[45,35],[45,34]],
    [[45,33],[44,33],[43,33],[42,33],[41,33]],
    [[40,33],[39,33],[38,33],[37,33],[37,34]],
    [[36,34],[35,34],[35,33],[34,33],[33,33]],
    [[32,33],[31,33],[31,34],[31,35],[30,35]],
    [[29,35],[29,34],[29,33],[29,32],[29,31]],
    [[28,31],[27,31],[27,30],[27,29],[27,28]],
    [[27,27]],
  ];
  for (const keepSurvivor of [false, true]) {
    const sim = createSimulation({ seed: 2, maxTurns: 20 });
    for (const path of routes) sim.step({ mice: [{ id:'m1-01', path }] });
    const paid = sim.inspect().stats;
    assert.equal(paid.evacuated, 1);
    assert.equal(paid.banked, 3);
    assert.equal(paid.score, 46);
    if (keepSurvivor) sim.step({ mice: [{ id:'m1-02', path:[[49,25],[48,25]] }] });
    while (!sim.done) sim.step();
    const { stats, mice } = sim.inspect();
    assert.equal(mice.length, Number(keepSurvivor));
    assert.equal(stats.lost, keepSurvivor ? 8 : 9);
    assert.equal(stats.penalty, Math.ceil(46 * stats.lost / 200));
    assert.equal(stats.score, paid.score - stats.penalty);
  }
});
