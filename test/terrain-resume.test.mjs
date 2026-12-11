import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPlanner } from '../game/strategy.mjs';
import { LiveSession } from '../server/live.mjs';
import { createJournal } from '../server/journal.mjs';
import { lastArena } from '../server/last-arena.mjs';

const confirmed = [20, 15], manuallyMarked = [999, 888];
const mouse = (id, position) => ({id, position, hp: 100, facing: 'up'});
const known = {cells: [[3, 4]], walls: [[5, 6]], spawnCells: [[3, 4]], spawnSites: [[3, 4]],
  confirmedExit: confirmed, exit: manuallyMarked};

test('restore only static geometry to an equal or later turn of the original round', () => {
  const previous = {roundId: 'round', turnNo: 22, known};
  const restored = createPlanner(previous).plan({roundId: 'round', turnNo: 22, mice: []});
  assert.deepEqual(restored.known.exit, confirmed);
  assert.deepEqual(restored.known.spawnCells, known.spawnCells);
  assert.deepEqual(restored.known.rings.center, confirmed);
  for (const arena of [{roundId: 'other', turnNo: 40}, {roundId: 'round', turnNo: 21}]) {
    const planner = createPlanner(previous);
    assert.deepEqual(planner.plan(arena).known, {cells: [], walls: [], exit: null});
    assert.deepEqual(planner.plan({roundId: 'round', turnNo: 40}).known, {cells: [], walls: [], exit: null});
  }
  const onlyManual = createPlanner({...previous, known: {cells: [], walls: [], exit: manuallyMarked}});
  assert.equal(onlyManual.plan({roundId: 'round', turnNo: 23}).known.exit, null);
});

async function runOneTurn(t, {lastView, environment = 'test', directory, turnNo = 25}) {
  const arena = {roundId: 'round', turnNo, nextTurnIn: 30, cells: [[7, 8],[8, 8]], mice: [mouse('new', [7, 8])]};
  let sent, journal;
  const posted = new Promise(resolve => { sent = resolve; });
  const session = new LiveSession({
    lastView, createPlanner,
    journalFactory: directory ? options => (journal = createJournal({...options, directory})) : undefined,
    transport: async (url, {body}) => {
      if (url.endsWith('/arena')) return {status: 200, body: arena};
      sent(body);
      return {status: 200, body: {}};
    },
  });
  t.after(() => session.stop());
  session.start({environment, token: 'fixture'});
  const batch = await posted;
  const state = session.stop();
  if (journal) await journal.close();
  return {batch, state};
}

test('journal restart carries survey into a second session and its next restored snapshot', {timeout: 7000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dats-survey-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const base = {environment: 'test', roundId: 'round'};
  const rows = [
    {...base, type: 'session.start', options: {exit: manuallyMarked, command: 'gather', mouseOrders: {old: {manual: true}}}},
    {...base, type: 'arena', turnNo: 22, cells: [[3, 4], confirmed], walls: [[5, 6]], coins: [[3, 4, 9]],
      mice: [mouse('old', [3, 4]), mouse('second', [4, 4]), mouse('third', [5, 4])], exits: [confirmed]},
  ];
  await writeFile(join(dir, 'live-0000-baseline.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
  const lastView = await lastArena(pathToFileURL(dir + '/'));
  assert.deepEqual(lastView.plan.known.exit, manuallyMarked);
  assert.deepEqual(lastView.plan.known.confirmedExit, confirmed);
  const {batch, state} = await runOneTurn(t, {lastView, directory: dir});
  assert.deepEqual(batch.mice.map(m => m.id), ['new']);
  assert.deepEqual(state.options, {});
  assert.deepEqual(state.arena.coins, []);
  assert.deepEqual(state.plan.known.confirmedExit, confirmed);
  assert.deepEqual(state.plan.known.exit, confirmed);
  assert.deepEqual(state.plan.known.spawnSites, [[4, 4]]);
  const latest = (await readdir(dir)).filter(n => n.startsWith('live-')).sort().at(-1);
  const events = (await readFile(join(dir, latest), 'utf8')).trim().split('\n').map(s => JSON.parse(s));
  const inherited = events.filter(row => row.type === 'map.restore');
  assert.equal(inherited.length, 1);
  assert.ok(inherited[0].seq < events.find(row => row.type === 'arena').seq);
  assert.equal(inherited[0].fromTurn, 22);
  assert.deepEqual(Object.keys(inherited[0].known).sort(), ['cells', 'confirmedExit', 'spawnCells', 'spawnSites', 'walls']);
  const again = await lastArena(pathToFileURL(dir + '/'));
  assert.deepEqual(again.plan.known, state.plan.known);
  assert.deepEqual(again.roster.map(r => r.id), ['new']);
});

test('the live session rejects a seed from another environment before planning or journaling', {timeout: 4000}, async t => {
  const lastView = {environment: 'test', arena: {roundId: 'round', turnNo: 23}, plan: {known}};
  const {state} = await runOneTurn(t, {lastView, environment: 'prod'});
  assert.deepEqual(state.plan.known, {cells: [[7, 8],[8, 8]], walls: [], exit: null});
});
