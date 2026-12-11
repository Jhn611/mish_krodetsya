import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lastArena } from '../server/last-arena.mjs';
import { updateRoster } from '../server/roster.mjs';

test('roster retains numbers and distinguishes losses, recalls and unknown disappearances', () => {
  const initial = updateRoster([], { mice: ['a','b','c','d','e'].map(id => ({ id })) });
  const roster = updateRoster(initial, { mice: [{ id: 'b' }], moves: [
    { mouseId: 'a', alive: false }, { mouseId: 'c', alive: true }, { mouseId: 'd', action: 'recall' },
  ] });
  assert.deepEqual(roster.map(r => r.status), ['dead','active','evacuated','recalled','absent']);
  const empty = updateRoster(roster, { mice: [] });
  assert.deepEqual(updateRoster(empty, { mice: [{ id: 'e' },{ id: 'a' }] }).map(r => r.id), ['e','a']);
});

test('restart restores the final official turn, its roster and terrain from the local journal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'last-arena-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const row = { roundId: 'real', type: 'arena', environment: 'test', mice: [{ id: 'one' }] };
  await writeFile(join(dir, 'live-game.jsonl'), [
    { ...row, turnNo: 1, cells: [[0,0]], mice: [{ id:'two' }, ...row.mice] },
    { ...row, turnNo: 2, cells: [[1,0]], moves: [{ mouseId:'two', alive:false }] },
    { type:'move.send', roundId:'real', turnNo:2, command:{turnNo:2}, decisions:[] },
  ].map(JSON.stringify).join('\n') + '\n{');
  const state = await lastArena(pathToFileURL(dir + '/'));
  assert.equal(state.arena.turnNo, 2);
  assert.deepEqual(state.plan.known.cells, [[0,0],[1,0]]);
  assert.equal(state.roster[0].status, 'dead');
  assert.equal(state.plan.command.turnNo, 2);
});
