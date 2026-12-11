import test from 'node:test';
import assert from 'node:assert/strict';
import { unitOutcome } from '../public/unit-feedback.mjs';

test('a stationary mouse losing health is visible even when the jury omits idle actions', () => {
  assert.equal(unitOutcome({ position:[286,44], hp:40 }, { position:[286,44], hp:50 }), 'Осталась на месте · −10 HP');
  assert.equal(unitOutcome({ position:[286,44], hp:40 }), '');
});

test('confirmed progress and jury stops are reported independently of the planned route', () => {
  assert.equal(unitOutcome(null, null, {action:'move', requested:5, steps:2, reason:'spawn'}), 'Шаги 2/5 · вход в спавн закрыт');
  assert.equal(unitOutcome(null, null, {action:'turn'}), 'Разворот');
  assert.equal(unitOutcome({position:[2,3]}, {position:[1,3]}), 'Сменила клетку');
});
