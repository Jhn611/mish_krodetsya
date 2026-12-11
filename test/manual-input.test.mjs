import test from 'node:test';
import assert from 'node:assert/strict';
import { bindManualInput, createManualInput } from '../public/manual-input.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(transport = async () => ({})) {
  const timers = new Map(), calls = [], accepted = [], errors = [];
  let time = 0, id = 0;
  const f = { ctx: { mouseId:'m', roundId:'r', turnNo:5, environment:'test', session:'first' } };
  const input = createManualInput({
    context: () => f.ctx, clientId:'fixture', changed() {}, accepted: (_, step) => accepted.push(step), failed: e => errors.push(e),
    setTimer: (callback, delay) => { timers.set(++id, {callback, at:time + delay}); return id; },
    clearTimer: handle => timers.delete(handle),
    post: (path, body, keepalive) => { calls.push({path, body, keepalive}); return transport(path, body); },
  });
  function advance(ms) {
    const end = time + ms;
    for (;;) {
      const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      time = next[1].at;
      next[1].callback();
    }
    time = end;
  }
  return Object.assign(f, {input, calls, accepted, errors, advance});
}

test('tap queues exactly one step, a held key renews for real observed turns and keyup cancels', async () => {
  const f = fixture();
  f.input.press('KeyW', 'up');
  f.advance(70);
  f.input.cancel('KeyW');
  f.advance(2000);
  await flush();
  assert.deepEqual(f.calls.map(c => c.path), ['manual']);
  f.input.press('KeyA', 'left');
  f.input.press('KeyA', 'left');
  await flush();
  f.advance(320);
  await flush();
  assert.equal(f.input.holding, true);
  f.ctx = {...f.ctx, turnNo:6};
  f.advance(500);
  await flush();
  f.input.cancel('ArrowLeft');
  assert.equal(f.input.direction, 'left');
  f.input.cancel('KeyA');
  f.advance(2500);
  assert.deepEqual(f.calls.map(c => [c.path, c.body.turnNo, c.body.renew, c.body.delta, c.keepalive]), [
    ['manual', 5, undefined, [0,-1], undefined], ['manual', 5, undefined, [-1,0], undefined],
    ['manual-hold', 5, undefined, [-1,0], undefined], ['manual-hold', 6, true, [-1,0], undefined],
    ['manual-hold', 6, undefined, null, true],
  ]);
  assert.deepEqual(f.calls.map(c => c.body.seq), [1,2,3,4,5]);
});

test('late replies after a mouse/round/session change, a rollback or loss of connectivity cannot resurrect motion', async () => {
  for (const change of [{mouseId:'another'}, {roundId:'new'}, {environment:'prod'}, {session:'next'}, {turnNo:4}, null]) {
    let ack;
    const f = fixture((path, body) => path === 'manual-hold' && body.delta ?
      new Promise(r => { ack = r; }) : Promise.resolve({}));
    f.input.press('KeyW', 'up');
    await flush();
    f.advance(320);
    f.advance(5000);
    assert.equal(f.calls.length, 2);
    f.ctx = change && {...f.ctx, ...change};
    f.input.check();
    assert.equal(f.calls.at(-1).body.delta, null);
    assert.equal(f.calls.at(-1).body.mouseId, 'm');
    ack({});
    await flush();
    f.advance(3000);
    assert.equal(f.calls.length, 3);
    assert.equal(f.input.holding, false);
  }
});

test('direction changes, delayed one-shot acknowledgements and rejected renewals do not replay inputs', async () => {
  const replies = [];
  const f = fixture((path, body) => {
    if (path === 'manual') return new Promise(r => replies.push(r));
    return body.renew ? Promise.reject(new Error('expired')) : Promise.resolve({});
  });
  f.input.press('KeyA', 'left');
  f.input.press('KeyD', 'right');
  f.advance(750);
  replies[1]({});
  await flush();
  replies[0]({});
  await flush();
  assert.deepEqual(f.accepted.map(s => s.delta), [[1,0]]);
  assert.deepEqual(f.calls.map(c => c.path), ['manual','manual','manual-hold']);
  f.advance(500);
  await flush();
  assert.deepEqual(f.errors.map(e => e.message), ['expired']);
  assert.equal(f.calls.at(-1).body.delta, null);
  f.advance(5000);
  assert.equal(f.input.direction, undefined);
  assert.equal(f.calls.length, 5);
});

function target() {
  const listeners = new Map();
  return {
    addEventListener(name, fn) { listeners.set(name, fn); },
    emit(name, props = {}) { listeners.get(name)?.({ preventDefault() {}, ...props }); },
  };
}
test('pointer capture, outside release, hidden tab, blur, focus and repeat keys release the correct input', async () => {
  const f = fixture(), pad = target(), doc = target(), view = target(), captured = [];
  const button = { dataset:{direction:'up'}, focus() {}, setPointerCapture:id => captured.push(id),
    closest:s => s === '[data-direction]' ? button : null };
  const plain = {closest:() => null};
  doc.querySelector = () => null;
  bindManualInput(f.input, pad, doc, view);
  const down = () => pad.emit('pointerdown', { button:0, pointerId:8, target:button });
  down();
  view.emit('pointerup', {pointerId:8, target:plain});
  pad.emit('click', {detail:1, target:button});
  assert.deepEqual(captured, [8]);
  assert.equal(f.calls.length, 1);
  for (const stop of [
    () => view.emit('blur'), () => view.emit('pagehide'), () => pad.emit('lostpointercapture', {pointerId:8}),
    () => view.emit('pointercancel', {pointerId:8}),
    () => { doc.hidden = true; doc.emit('visibilitychange'); doc.hidden = false; },
    () => doc.emit('focusin', {target:{closest:() => true}}),
  ]) {
    down();
    await flush();
    f.advance(320);
    await flush();
    stop();
    assert.equal(f.calls.at(-1).body.delta, null);
    assert.equal(f.input.holding, false);
  }
  const before = f.calls.length;
  doc.emit('keydown', {code:'KeyW', repeat:true, target:plain});
  doc.emit('keydown', {code:'KeyW', ctrlKey:true, target:plain});
  doc.emit('keydown', {code:'KeyW', target:{closest:() => true}});
  assert.equal(f.calls.length, before);
  pad.emit('click', {detail:0, target:button});
  assert.equal(f.calls.length, before+1);
  assert.equal(f.input.direction, undefined);
});
