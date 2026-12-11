import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSimulation } from '../game/simulator.mjs';
import { createPlanner } from '../game/strategy.mjs';
import { createSimulationJournalReceiver } from '../server/simulation-journal.mjs';

function recorder() {
  const files = [];
  const receiver = createSimulationJournalReceiver(({ source }) => {
    assert.equal(source, 'simulation');
    const rows = [];
    files.push(rows);
    return {
      file: 'logs/session-' + files.length + '.jsonl',
      async write(type, fields) { rows.push({ type, ...fields }); return true; },
      async close() { return true; },
    };
  });
  return { receiver, files };
}

function run() {
  const seed = 42, maxTurns = 2, mode = 'balanced', sessionId = randomUUID();
  const sim = createSimulation({ seed, maxTurns }), planner = createPlanner();
  return () => {
    const arena = sim.arena(), { roundId, turnNo } = arena;
    const { command, decisions } = planner.plan(arena, { mode, turnLimit: maxTurns });
    const { mice, moves, trapEvents } = sim.step(command);
    const { stats, events } = sim.inspect();
    return { kind: 'turn', sessionId, roundId, turnNo, seed, maxTurns, mode, centerKnown: false,
      actor: 'autopilot', command, decisions, mice, moves, trapEvents, events, stats, done: sim.done };
  };
}

test('a simulation trace preserves correlated commands and outcomes in order, even when an ACK is retried', async () => {
  const { receiver, files } = recorder();
  const execute = run(), first = execute(), last = execute();
  const accepted = await Promise.all([receiver.accept(first), receiver.accept(first), receiver.accept(last)]);
  assert.equal(new Set(accepted.map(value => value.file)).size, 1);
  await receiver.accept(last);
  const [rows] = files;
  assert.deepEqual(rows.map(row => row.type), ['session.start', 'turn', 'turn', 'session.end']);
  assert.deepEqual(rows[1].command, first.command);
  assert.deepEqual(rows[1].moves, first.moves);
  assert.deepEqual(rows[2].stats, last.stats);
  assert.deepEqual(rows.map(row => row.turnNo), [1, 1, 2, 2]);
});

test('reset ends only an already played scenario and a replay receives a separate file', async () => {
  const { receiver, files } = recorder();
  const first = run()();
  assert.deepEqual(await receiver.accept({ sessionId: randomUUID(), kind: 'end' }), { file: null });
  assert.equal(files.length, 0);
  const result = await receiver.accept(first);
  await receiver.accept({ sessionId: first.sessionId, kind: 'end' });
  const replay = await receiver.accept(run()());
  assert.notEqual(result.file, replay.file);
  assert.equal(files[0].at(-1).reason, 'reset');
  await assert.rejects(receiver.accept({ ...first, sessionId: '../other-file' }));
  await assert.rejects(receiver.accept({ ...first, roundId: 'another-round' }));
  assert.equal(files.length, 2);
});

test('a failed write is reported to the browser', async () => {
  const receiver = createSimulationJournalReceiver(() => ({
    file: 'logs/failed.jsonl', write: async () => false, close: async () => false,
  }));
  await assert.rejects(receiver.accept(run()()), /на диск/);
});
