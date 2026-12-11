import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { LiveSession } from './live.mjs';

const freshPlanner = () => ({
  plan(arena) {
    return { command: { roundId: arena.roundId, turnNo: arena.turnNo, mice: arena.mice.map(m => ({ id: m.id, facing:'down' })) } };
  },
});

async function until(check, timeout = 6000) {
  const end = performance.now() + timeout;
  while (!check()) {
    assert.ok(performance.now() < end, 'Тайм-аут ожидания состояния сессии');
    await delay(15);
  }
}

test('live accepts exactly one batch per fresh turn and clears map orders on round rollover', async t => {
  const reads = [['a', 1], ['a', 1], ['a', 2], ['b', 1]];
  const moves = [];
  const times = [];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { token, body }) => {
    assert.equal(token, 'secret-one');
    assert.equal(new URL(url).origin, 'https://games-test.datsteam.dev');
    times.push(performance.now());
    if (url.endsWith('/arena')) {
      const [roundId, turnNo] = reads.shift() ?? ['b', 1];
      return { status: 200, body: { roundId, turnNo, mice: [{ id: 'mouse' }], nextTurnIn: 0 } };
    }
    assert.ok(url.endsWith('/move'));
    moves.push([body.roundId, body.turnNo]);
    if (body.roundId === 'a' && body.turnNo === 1) return { status: 400, body: { code: 1, errors: ['Turn ended'] } };
    return { status: 200, body: { code: 0, errors: [] } };
  } });
  t.after(() => session.stop());
  session.start({ environment: 'test', token: 'secret-one', options: { waypoint: [10, 15], exit: [5, 7], mode: 'cautious' } });
  await until(() => session.snapshot().movesSent === 2);
  assert.deepEqual(moves, [['a', 1], ['a', 2], ['b', 1]]);
  assert.deepEqual(session.snapshot().options, { waypoint: null, exit: null, mode: 'cautious' });
  assert.deepEqual(session.snapshot().arena.enemy, []);
  assert.equal(session.snapshot().requests, 7);
  assert.equal(session.snapshot().lastError, null);
  assert.ok(!JSON.stringify(session.snapshot()).includes('secret-one'));
  for (let i = 3; i < times.length; i++) assert.ok(times[i] - times[i - 3] >= 1000);
});

test('stop cancels pending work, also preserving Retry-After on immediate reconnect', async t => {
  const times = [];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { token }) => {
    assert.ok(url.endsWith('/arena'));
    times.push(performance.now());
    if (times.length === 1) return { status: 429, retryAfter: '1', body: {} };
    return { status: 401, body: { errors: ['invalid token ' + token] } };
  } });
  t.after(() => session.stop());
  const options = { environment: 'prod', token: 'secret-two' };
  session.start(options);
  await until(() => session.snapshot().phase === 'retrying');
  session.stop();
  session.start(options);
  await until(() => session.snapshot().phase === 'error');
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 999);
  assert.equal(session.snapshot().running, false);
  assert.ok(!JSON.stringify(session.snapshot()).includes(options.token));
});

test('a late response belonging to a stopped session cannot issue commands or mutate its replacement', async t => {
  let reply, oldSignal;
  const session = new LiveSession({ createPlanner: freshPlanner, transport: (url, { token, signal }) => {
    assert.ok(url.endsWith('/arena'));
    if (token === 'old') return new Promise(resolve => { reply = resolve; oldSignal = signal; });
    return Promise.resolve({ status: 403, body: { error: 'Access denied' } });
  } });
  t.after(() => session.stop());
  session.start({ environment: 'test', token: 'old' });
  await until(() => reply);
  session.stop();
  assert.ok(oldSignal.aborted);
  session.start({ environment: 'prod', token: 'new' });
  reply({ status: 200, body: { roundId: 'old', turnNo: 5 } });
  await until(() => session.snapshot().phase === 'error');
  assert.equal(session.snapshot().arena, null);
  assert.equal(session.snapshot().requests, 1);
});

test('skips a turn whose window closes before the next request slot and uses the fresh turn', async t => {
  const posted = [];
  let n = 0;
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { body }) => {
    if (url.endsWith('/arena')) {
      n++;
      return { status: 200, body: { roundId: 'active', turnNo: n, mice:[{id:'m'}], nextTurnIn: n === 1 ? 0.08 : 1.5 } };
    }
    posted.push(body.turnNo);
    return { status: 200, body: { code: 0 } };
  } });
  t.after(() => session.stop());
  session.start({ environment: 'test', token: 'credential' });
  await until(() => session.snapshot().movesSent === 1);
  assert.deepEqual(posted, [2]);
  assert.equal(session.snapshot().missedDeadlines, 1);
});

test('offline schedule and logs use the same slots as a subsequent connection, without opening an arena', async t => {
  const calls = [];
  const rounds = { now: '2026-12-11T15:00:00Z', rounds: [{ name: 'test', status: 'active' }] };
  const logs = [{ time: '2026-12-11T15:00:00Z', message: 'move truncated' }];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { token }) => {
    assert.equal(token, 'read-only');
    const path = new URL(url).pathname;
    calls.push({ path, at: performance.now() });
    if (path === '/api/arena') return { status: 401, body: {} };
    return { status: 200, body: path === '/api/logs' ? logs : rounds };
  } });
  t.after(() => session.stop());
  const login = { environment: 'test', token: 'read-only' };
  const first = session.readInfo({ resource: 'rounds', ...login });
  await assert.rejects(session.readInfo({ resource: 'logs', ...login }), /выполняется/);
  assert.deepEqual(await first, rounds);
  assert.deepEqual(await session.readInfo({ resource: 'logs', ...login }), logs);
  assert.equal(session.snapshot().running, false);
  assert.equal(session.snapshot().arena, null);
  session.start(login);
  await until(() => session.snapshot().phase === 'error');
  assert.deepEqual(calls.map(c => c.path), ['/api/rounds', '/api/logs', '/api/arena']);
  assert.ok(calls[2].at - calls[0].at >= 699);
});

test('active diagnostics time out before the next turn and leave both move windows available', async t => {
  const paths = [];
  let turnNo = 0;
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { signal, token }) => {
    assert.equal(token, 'active-token');
    paths.push(new URL(url).pathname);
    if (url.endsWith('/arena')) return { status: 200, body: { roundId: 'r', turnNo: ++turnNo, mice:[{id:'m'}], nextTurnIn: 1.6 } };
    if (url.endsWith('/move')) return { status: 200, body: {} };
    await delay(5000, undefined, { signal });
    return { status: 200, body: [] };
  } });
  t.after(() => session.stop());
  session.start({ environment: 'prod', token: 'active-token' });
  await assert.rejects(session.readInfo({ resource: 'logs' }));
  await until(() => session.snapshot().movesSent === 2);
  assert.deepEqual(paths, ['/api/arena', '/api/move', '/api/logs', '/api/arena', '/api/move']);
  assert.equal(session.snapshot().missedDeadlines, 0);
});

test('a captain recall replaces a computed move during its rate-limit gap and survives a lost acknowledgement without replay', async t => {
  const sent = [];
  const turns = [7, 7, 8];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { body }) => {
    if (url.endsWith('/arena')) {
      return { status: 200, body: { roundId: 'r', turnNo: turns.shift() ?? 8, mice: ['x', 'y'].map(id => ({ id, hp: 100 })) } };
    }
    sent.push(body);
    if (sent.length === 1) throw new Error('Connection reset after sending');
    return { status: 200, body: { code: 0 } };
  } });
  t.after(() => session.stop());
  assert.throws(() => session.requestRecall(), /подключите/);
  session.start({ environment: 'test', token: 'captain' });
  await until(() => session.snapshot().plan?.command.turnNo === 7);
  assert.equal(sent.length, 0);
  const queued = session.requestRecall();
  assert.equal(queued.recallPending, true);
  assert.deepEqual(queued.plan.decisions.map(d => [d.id, d.role]), [['x', 'recall'], ['y', 'recall']]);
  assert.throws(() => session.requestRecall(), /уже запрошен/);
  await until(() => sent.length === 2);
  assert.deepEqual(sent[0], { roundId: 'r', turnNo: 7, mice: [], recall: true });
  assert.equal(sent[1].turnNo, 8);
  assert.equal(sent[1].recall, undefined);
  assert.equal(session.snapshot().recallPending, false);
});

test('a queued recall cannot transfer to a different squad or round', async t => {
  let read = 0;
  const arenas = [
    { roundId: 'a', turnNo: 1, mice: [{ id: 'x' }], nextTurnIn: .07 },
    { roundId: 'a', turnNo: 2, mice: [{ id: 'y' }], nextTurnIn: .07 },
    { roundId: 'b', turnNo: 1, mice: [{ id: 'y' }], nextTurnIn: 0 },
    { roundId: 'b', turnNo: 2, mice: ['a','b','c','d'].map(id => ({ id })), nextTurnIn: 0 },
  ];
  const sent = [];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { body }) => {
    if (url.endsWith('/arena')) return { status: 200, body: arenas[Math.min(read++, 3)] };
    sent.push(body);
    return { status: 200, body: {} };
  } });
  t.after(() => session.stop());
  session.start({ environment: 'test', token: 'captain' });
  await until(() => read === 1);
  session.requestRecall();
  await until(() => read === 2);
  assert.equal(session.snapshot().recallPending, false);
  session.requestRecall();
  await until(() => sent.length === 1);
  assert.equal(sent[0].roundId, 'b');
  assert.equal(sent[0].recall, undefined);
  assert.equal(session.snapshot().recallPending, false);
  await until(() => read === 4);
  assert.throws(() => session.requestRecall(), /от одной до трёх/);
});

test('a stopped session discards unsent captain orders even if restarted on the same squad', async t => {
  const sent = [];
  const session = new LiveSession({ createPlanner: freshPlanner, transport: async (url, { body }) => {
    if (url.endsWith('/arena')) return { status: 200, body: { roundId: 'r', turnNo: 2, mice: [{ id: 'a' }] } };
    sent.push(body);
    return { status: 200, body: {} };
  } });
  t.after(() => session.stop());
  const login = { environment: 'test', token: 'captain' };
  session.start(login);
  await until(() => session.snapshot().plan);
  session.requestRecall();
  assert.equal(session.stop().recallPending, false);
  session.start(login);
  await until(() => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].recall, undefined);
});

test('live journal correlates observed outcomes, actual captain orders, rejected moves and missed turns', async t => {
  const entries = [];
  const posted = [];
  let closed = false;
  const token = 'journal-test-credential';
  const outcomes = [{ mouseId: 'm', steps: 0, reason: 'collision' }];
  const traps = [{ mouseId: 'm', type: 'hatch', position: [7, 5] }];
  const turns = [4, 4, 6];
  const session = new LiveSession({
    createPlanner: freshPlanner,
    journalFactory: ({ source, environment, secret }) => {
      assert.equal(source, 'live');
      assert.equal(environment, 'test');
      assert.equal(secret, token);
      return {
        file: 'logs/live-example.jsonl',
        write: (type, fields) => { assert.ok(!closed); entries.push({ type, ...fields }); },
        close: () => { closed = true; },
      };
    },
    transport: async (url, { body }) => {
      if (url.endsWith('/arena')) {
        const turnNo = turns.shift();
        if (turnNo === undefined) return { status: 403, body: {} };
        return { status: 200, body: {
          roundId: 'r', turnNo, mice: [{ id: 'm', hp: 50 }], moves: outcomes, trapEvents: traps,
          nextTurnIn: turnNo === 6 ? 0.01 : 0,
        } };
      }
      posted.push(body);
      return { status: 400, body: { code: 2, errors: ['late ' + token] } };
    },
  });
  t.after(() => session.stop());
  session.start({ token, environment: 'test', options: { mode: 'balanced' } });
  assert.equal(session.snapshot().logFile, 'logs/live-example.jsonl');
  await until(() => session.snapshot().plan?.command.turnNo === 4);
  session.updateOptions({ waypoint: [1, 2] });
  session.requestRecall();
  await until(() => closed);
  const byType = type => entries.filter(e => e.type === type);
  assert.equal(entries[0].type, 'session.start');
  assert.equal(entries.at(-1).type, 'session.end');
  assert.equal(entries.at(-1).phase, 'error');
  assert.deepEqual(byType('arena').map(e => e.turnNo), [4, 6]);
  assert.deepEqual(byType('arena')[0].moves, outcomes);
  assert.deepEqual(byType('arena')[0].trapEvents, traps);
  assert.deepEqual(byType('options')[0].options.waypoint, [1, 2]);
  assert.deepEqual(byType('recall.request')[0].mice, ['m']);
  assert.deepEqual(byType('move.send').map(e => e.command), posted);
  const [sent] = byType('move.send');
  assert.equal(sent.command.recall, true);
  assert.equal(sent.decisions[0].role, 'recall');
  const response = byType('http.result').find(e => e.path === '/api/move');
  assert.deepEqual([response.roundId, response.turnNo, response.status, response.code], ['r', 4, 400, 2]);
  assert.ok(response.durationMs >= 0);
  assert.match(response.error, /late/);
  assert.deepEqual(byType('turn.gap').map(e => [e.first, e.last]), [[5, 5]]);
  assert.deepEqual(byType('turn.missed').map(e => e.turnNo), [6]);
  assert.ok(!JSON.stringify(entries).includes(token));
});

test('an unavailable journal reports its failure while the live loop continues', async t => {
  let requests = 0;
  const session = new LiveSession({
    createPlanner: freshPlanner,
    journalFactory() { throw new Error('volume offline'); },
    transport: async () => { requests++; return { status: 403, body: {} }; },
  });
  t.after(() => session.stop());
  session.start({ token: 'test-only', environment: 'test' });
  assert.match(session.snapshot().logError, /volume offline/);
  assert.equal(session.snapshot().logFile, null);
  await until(() => session.snapshot().phase === 'error');
  assert.equal(requests, 1);
});

test('idle turns are journaled once and omit POST even inside a missed slot; single actions and recall still post', async t => {
  const entries=[],posted=[],turns=[1,1,2,3,4,5,6,7,8];
  const batches=[{mice:[]},{mice:[{id:'m'},{id:'n',path:[],equip:[]}]},
    {mice:[{id:'m'},{id:'n',facing:'left'}]}, {mice:[{id:'m',heal:1}]},
    {mice:[{id:'m',equip:['cap']}]},{mice:[{id:'m',path:[[1,2]]}]},
    {mice:[{id:'m',target:'enemy',path:[[2,2]]}]},{mice:[],recall:true}];
  const session=new LiveSession({
    journalFactory:()=>({write:(type,row)=>entries.push({type,...row}),close() {}}),
    createPlanner:()=>({plan(a){return {command:{roundId:'r',turnNo:a.turnNo,...batches[a.turnNo-1]},decisions:[{role:'wait'}]};}}),
    transport:async(url,{body})=>{
      if (url.endsWith('/move')) {posted.push(body);return {status:200,body:{code:0}};}
      const turnNo=turns.shift();
      if (!turnNo) return {status:403,body:{}};
      return {status:200,body:{roundId:'r',turnNo,nextTurnIn:turnNo<=2 ? 0.03 : 0}};
    },
  });
  t.after(()=>session.stop()); session.start({token:'fixture',environment:'test'});
  await until(()=>!session.snapshot().running,9500);
  assert.deepEqual(posted.map(c=>c.turnNo),[3,4,5,6,7,8]);
  assert.deepEqual(posted[0].mice,batches[2].mice);
  assert.equal(session.snapshot().missedDeadlines,0);
  assert.equal(session.snapshot().movesSent,6);
  assert.deepEqual(entries.filter(row=>row.type==='move.idle').map(r=>[r.turnNo,r.decisions[0].role]),[[1,'wait'],[2,'wait']]);
});

test('previous own positions and HP only compare neighboring turns of the same round',async t=>{
  const seen=[];let reads=0;const sequence=[['r',1],['r',2],['r',2],['r',5],['s',0]];
  const session=new LiveSession({createPlanner:()=>({plan:a=>({command:{roundId:a.roundId,turnNo:a.turnNo,mice:[]}})}),
    transport:async()=>{
      seen.push(structuredClone(session.snapshot().previousMice));
      if (reads===sequence.length) return {status:403,body:{}};
      const [roundId,turnNo]=sequence[reads++];
      return {status:200,body:{roundId,turnNo,nextTurnIn:0.01,mice:[{id:'m',position:[reads,7],hp:100-reads,pocket:{coins:2}}]}};
    }});
  t.after(()=>session.stop());session.start({environment:'test',token:'fixture'});
  await until(()=>!session.snapshot().running);
  const prior=[{id:'m',position:[1,7],hp:99}];
  assert.deepEqual(seen,[[],[],prior,prior,[],[]]);
});
