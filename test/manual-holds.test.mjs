import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { ManualHolds } from '../server/manual-holds.mjs';
import { LiveSession } from '../server/live.mjs';

const clientId = 'captain-browser-01';
const start = { clientId, seq:1, roundId:'r', mouseId:'a', delta:[1,0] };
const arena = turnNo => ({roundId:'r', turnNo, mice:[{id:'a',hp:100},{id:'b',hp:100}]});

test('direction starts next turn, expires without renewal and cannot be resurrected by a late heartbeat', () => {
  const holds = new ManualHolds();
  holds.update(start, 7, 0);
  assert.deepEqual({...holds.steps(arena(7), 20)}, {});
  assert.deepEqual(holds.steps(arena(8), 1000).a, [1,0]);
  holds.update({...start, seq:2, renew:true}, 8, 1000);
  assert.deepEqual(holds.steps(arena(9), 2300).a, [1,0]);
  assert.throws(() => holds.update({...start, seq:3, renew:true}, 9, 2600), /завершено/);
  assert.deepEqual({...holds.steps(arena(10), 2601)}, {});
});

test('release wins over reordered input, and one browser cannot release another operator’s hold', () => {
  const holds = new ManualHolds();
  holds.update({...start, delta:null, seq:3}, 7, 0);
  holds.update(start, 7, 10);
  assert.deepEqual({...holds.steps(arena(8), 20)}, {});
  assert.ok(holds.acceptTap(start));
  assert.equal(holds.acceptTap(start), false);
  holds.update({...start, seq:4}, 8, 30);
  holds.update({...start, clientId:'captain-browser-02',delta:[0,-1]}, 8, 40);
  holds.update({...start, delta:null, seq:5}, 8, 45);
  assert.deepEqual(holds.steps(arena(9), 50).a, [0,-1]);
  assert.deepEqual({...holds.steps({...arena(10),mice:[]}, 55)}, {});
});

test('release between planning and sending stops a held mouse while other mice still play', {timeout:6000}, async t => {
  let turn = 0, firstMovingPlan;
  const batches = [];
  const session = new LiveSession({
    transport:async (url,{body}) => {
      if (url.endsWith('/arena')) return {status:200, body:arena(++turn)};
      batches.push(body);
      return {status:200,body:{}};
    },
    createPlanner:() => ({plan(a,options) {
      const step = options.manualSteps.a;
      if (a.turnNo === 2 && step) firstMovingPlan = true;
      return {command:{ roundId:'r',turnNo:a.turnNo,mice:[step ? {id:'a',path:[step]} : {id:'a'}, {id:'b',facing:'right'}] }};
    }}),
  });
  t.after(() => session.stop());
  session.start({environment:'test',token:'fixture'});
  async function until(check) { while (!check()) await delay(8); }
  await until(() => session.snapshot().phase === 'playing');
  session.updateMouse({...start, turnNo:1, manual:true});
  session.updateHold({...start,turnNo:1});
  await until(() => firstMovingPlan);
  session.updateHold({...start,seq:2,delta:null,turnNo:1});
  await until(() => batches.some(b => b.turnNo === 2));
  assert.deepEqual(batches[1].mice,[{id:'a'},{id:'b',facing:'right'}]);
});
