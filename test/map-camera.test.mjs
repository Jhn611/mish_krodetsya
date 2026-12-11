import test from 'node:test';
import assert from 'node:assert/strict';
import { createMap } from '../public/map.mjs';

// Exercise the same pointer events, drawing pass and map API used by the console.
function fixture() {
  const events = new Map(), clicks = [], text = [];
  let frame, pointer, pixels;
  const noop = () => {};
  const ctx = { createRadialGradient: () => ({ addColorStop: noop }), fillText: s => text.push(s) };
  for (const name of ['setTransform', 'clearRect', 'fillRect', 'beginPath', 'moveTo', 'lineTo',
    'closePath', 'fill', 'stroke', 'strokeRect', 'setLineDash', 'arc', 'save', 'restore', 'translate', 'rotate', 'scale']) ctx[name] = noop;
  globalThis.devicePixelRatio = 1;
  globalThis.ResizeObserver = class { observe() {} };
  globalThis.requestAnimationFrame = cb => { frame = cb; return 1; };
  const canvas = {
    clientWidth: 800, clientHeight: 600, getContext: () => ctx, setPointerCapture: noop,
    getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; },
    addEventListener: (type, fn) => events.set(type, fn),
  };
  const map = createMap(canvas, (...args) => clicks.push(args), (...args) => { pointer = args; },
    (_, cell) => { pixels = cell; });
  const arena = { roundId: 'one', cells: [[0, 0], [1200, 800]], mice: [
    { id: 'scout', position: [20, 24] },
    { id: 'carrier', position: [1020, 250], pocket: { coins: 7, cheese: 2 }, equipment: { armor: 1 } },
  ] };
  function flush() {
    const draw = frame;
    frame = undefined;
    text.length = 0;
    draw();
  }
  function event(type, x, y, props) {
    events.get(type)({ pointerId: 1, button: 0, clientX: x, clientY: y, preventDefault: noop, ...props });
  }
  function tap(x, y, timeStamp) {
    event('pointerdown', x, y, { timeStamp });
    event('pointerup', x, y, { timeStamp });
  }
  function cellAt(x, y) {
    event('pointermove', x, y);
    return pointer;
  }
  map.render({ arena, selected: 'scout' });
  flush();
  return { arena, canvas, map, event, tap, cellAt, flush, text, clicks, get pixels() { return pixels; } };
}

test('focus, resize, terrain discovery and wheel zoom preserve world coordinates on a large map', () => {
  const f = fixture();
  assert.deepEqual(f.cellAt(400, 300), [20, 24]);
  assert.ok(f.pixels >= 10);
  assert.equal(f.map.focus('absent'), false);
  assert.equal(f.map.focus('carrier'), true);
  f.map.render({ arena: f.arena, selected: 'carrier' });
  f.flush();
  assert.deepEqual(f.cellAt(400, 300), [1020, 250]);
  assert.ok(f.pixels >= 32);
  assert.deepEqual(f.text, ['7', '2', '1']);
  const cell = f.pixels;
  f.map.render({ arena: { ...f.arena, cells: [...f.arena.cells, [-1400, 2200]] }, selected: 'carrier' });
  f.canvas.clientWidth = 920;
  f.flush();
  assert.equal(f.pixels, cell);
  assert.deepEqual(f.cellAt(460, 300), [1020, 250]);
  const anchor = f.cellAt(588, 236);
  f.event('wheel', 588, 236, { deltaY: -220, deltaMode: 0 });
  f.flush();
  assert.deepEqual(f.cellAt(588, 236), anchor);
  assert.ok(f.pixels > cell);
  for (let i = 0; i < 10; i++) f.map.change(1);
  assert.equal(f.pixels, 128);
});

test('fit shows the explored area, double tap focuses a carrier, and picking keeps exact cells', () => {
  const f = fixture();
  f.map.fit();
  f.flush();
  assert.deepEqual(f.cellAt(400, 300), [600, 400]);
  assert.ok(f.pixels < 1);
  assert.ok(!f.text.includes('7'));
  const x = 400 + (1020 - 600) * f.pixels, y = 300 + (250 - 400) * f.pixels;
  f.tap(x, y, 10);
  f.tap(x, y, 170);
  f.flush();
  assert.equal(f.clicks.length, 1);
  assert.deepEqual(f.clicks[0], [[1020, 250], '.']);
  assert.deepEqual(f.cellAt(400, 300), [1020, 250]);
  assert.ok(f.pixels >= 32);
  f.map.fit();
  f.map.render({ arena: f.arena, picking: true });
  f.flush();
  const target = f.cellAt(x + 3, y);
  f.tap(x + 3, y, 800);
  f.tap(x + 3, y, 900);
  assert.deepEqual(f.clicks.at(-1)[0], target);
  assert.ok(f.pixels < 1);
});

test('spawn and ring guides expand the overview while unknown ring cells remain unknown to a map click', () => {
  const f = fixture();
  const arena = {roundId: 'one', mice: [{id: 'scout', position: [10, 20]}], cells: [[10, 20]]};
  const known = {spawnSites: [[10, 20]]};
  f.map.render({arena, known});
  f.flush();
  assert.ok(f.text.includes('Старт'));
  f.map.render({arena, known: {...known, rings: {center: [110, 20], centerSource: 'spawns',
    outer: {radius: 100, source: 'corridor'}, inner: {radius: 50, source: 'estimate'}}}, picking: true});
  f.map.fit();
  f.flush();
  assert.deepEqual(f.cellAt(400, 300), [110, 20]);
  assert.ok(f.text.includes('Внешнее · по дуге'));
  assert.ok(f.text.includes('Внутреннее · оценка'));
  f.tap(400 + 50 * f.pixels, 300, 700);
  assert.deepEqual(f.clicks.at(-1), [[160, 20], undefined]);
  assert.equal(f.map.focus('scout'), true);
  assert.deepEqual(f.cellAt(400, 300), [10, 20]);
});
