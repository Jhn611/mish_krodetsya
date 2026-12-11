import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createJournal } from '../server/journal.mjs';

async function temp(t) {
  const directory = await mkdtemp(join(tmpdir(), 'datsescape-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('JSONL preserves call order, snapshots live data and flushes queued writes on close', async t => {
  const directory = await temp(t);
  const journal = createJournal({ source: 'live', environment: 'test', directory });
  const observation = { hp: 100 };
  const first = journal.write('arena', { roundId: 'R', turnNo: 5, observation, seq: -1 });
  observation.hp = 50;
  const second = journal.write('move', { roundId: 'R', turnNo: 5, observation });
  const closing = journal.close();
  assert.equal(journal.close(), closing);
  assert.deepEqual(await Promise.all([first, second, closing]), [true, true, true]);
  assert.equal(await journal.write('after.close'), false);
  const raw = await readFile(join(directory, basename(journal.file)), 'utf8');
  assert.ok(raw.endsWith('\n'));
  const rows = raw.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(r => [r.type, r.seq, r.observation.hp]), [['arena', 1, 100], ['move', 2, 50]]);
  assert.ok(rows.every(r => r.source === 'live' && r.environment === 'test' && r.roundId === 'R' && r.turnNo === 5));
  for (const { time } of rows) assert.equal(new Date(time).toISOString(), time);
});

test('redacts credential fields, embedded secrets in values and echoed property names', async t => {
  const directory = await temp(t);
  const secret = 'test-credential"with-escapes';
  const journal = createJournal({ source: 'live', directory, secret });
  await journal.write('error', {
    message: 'The server echoed ' + secret + '\n during the request',
    nested: [{ ['echo ' + secret]: true, keep: 'ok', 'X-Auth-Token': 'another-private-string' }],
    HeaderS: { Cookie: 'some-cookie' }, api_key: 'some-key', accessToken: 'another-token',
  });
  assert.equal(await journal.close(), true);
  const row = JSON.parse(await readFile(join(directory, basename(journal.file)), 'utf8'));
  assert.deepEqual(row.nested, [{ keep: 'ok' }]);
  assert.ok(!row.message.includes(secret));
  assert.ok(row.message.endsWith('\n during the request'));
  assert.ok(!('HeaderS' in row) && !('api_key' in row) && !('accessToken' in row));
});

test('parallel sessions get separate files and disk errors return false without interrupting play', async t => {
  const directory = await temp(t);
  const first = createJournal({ source: 'sim', directory });
  const second = createJournal({ source: 'sim', directory });
  assert.notEqual(first.file, second.file);
  assert.deepEqual(await Promise.all([first.close(), second.close()]), [true, true]);
  assert.equal((await readdir(directory)).length, 2);

  const notDirectory = join(directory, 'occupied');
  await writeFile(notDirectory, 'file');
  const errors = [];
  const broken = createJournal({ source: 'live', directory: notDirectory, onError: e => errors.push(e) });
  assert.deepEqual(await Promise.all([broken.write('one'), broken.write('two'), broken.close()]), [false, false, false]);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /Ошибка записи игрового журнала/);
});
