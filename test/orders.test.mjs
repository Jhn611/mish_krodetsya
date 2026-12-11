import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveSession } from '../server/live.mjs';
import { teamOptions } from '../server/orders.mjs';

test('team option patches preserve omitted fields and only accept recognized commands', () => {
  assert.deepEqual(teamOptions({command:'split', mouseOrders:{x:{manual:true}}}), {command:'split'});
  assert.equal(teamOptions({}, true).mode, 'balanced');
  assert.throws(() => teamOptions({command:'bad'}));
  assert.throws(() => teamOptions({waypoint:[3,0.4]}));
  assert.deepEqual(teamOptions({waypoint:[-403,912]}).waypoint, [-403,912]);
});

test('a personal step lasts one observed turn and individual instructions expire with the mouse', async t => {
  const turns = [1,2,2,3,4], plans = [];
  const createPlanner = () => ({
    plan(arena, options) {
      plans.push({ turn:arena.turnNo, options:structuredClone(options) });
      return { command:{ roundId:arena.roundId, turnNo:arena.turnNo, mice:[] } };
    },
  });
  const session = new LiveSession({createPlanner, transport:async url => {
    if (!url.endsWith('/arena')) return {status:200,body:{}};
    const turnNo = turns.shift() ?? 4;
    return {status:200,body:{roundId:'r',turnNo, mice: (turnNo < 4 ? ['a','b'] : ['b']).map(id=>({id}))}};
  }});
  t.after(() => session.stop());
  session.start({environment:'test',token:'fixture',options:{command:'coins',formation:true}});
  async function waitFor(check) {
    const end = Date.now() + 5500;
    while (!check()) { assert.ok(Date.now() < end); await delay(10); }
  }
  await waitFor(() => plans.length);
  const context = {mouseId:'a',roundId:'r',turnNo:1};
  assert.throws(() => session.queueStep({...context,delta:[0,1]}));
  assert.throws(() => session.updateMouse({...context,mouseId:'other',mode:'evacuate'}));
  session.updateMouse({...context,manual:true,command:'auto',waypoint:[-3,40]});
  session.updateMouse({...context,mouseId:'b',command:'gather'});
  session.queueStep({...context,delta:[0,1]});
  session.queueStep({...context,delta:[-1,0]});
  assert.throws(() => session.queueStep({...context,delta:[1,1]}));
  await waitFor(() => plans.at(-1).turn === 4);
  assert.deepEqual(plans.map(p=>p.turn), [1,2,3,4]);
  assert.deepEqual(plans[1].options.manualSteps, {a:[-1,0]});
  assert.deepEqual(plans[2].options.manualSteps, {});
  assert.deepEqual(session.snapshot().options, {command:'coins',formation:true,mouseOrders:{b:{command:'gather'}}});
  assert.deepEqual(session.snapshot().pendingSteps, {});
  assert.throws(() => session.queueStep({...context,delta:[1,0]}));
});
