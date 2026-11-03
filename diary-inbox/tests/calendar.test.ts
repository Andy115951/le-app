import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateMonth, monthDays, moveMonth } from '../src/calendar.ts';
import { validDate } from '../src/core.ts';

test('calendar preserves leap days and aligns Monday-first weeks', () => {
  const leap = monthDays(dateMonth('2024-02-29'));
  assert.equal(leap.slice(0, 3).every(d => d === null), true);
  assert.equal(leap.filter(Boolean).length, 29);
  assert.ok(leap.includes('2024-02-29'));
  assert.equal(monthDays(dateMonth('2025-02-01')).filter(Boolean).length, 28);
  assert.equal(leap.length % 7, 0);
});
test('calendar crosses year boundaries without spilling outside four-digit years', () => {
  assert.deepEqual(moveMonth({ year: 2024, month: 11 }, 1), { year: 2025, month: 0 });
  assert.deepEqual(moveMonth({ year: 2025, month: 0 }, -1), { year: 2024, month: 11 });
  for (const year of [0, 99, 1900, 2000, 9999]) {
    for (let month = 0; month < 12; month++) assert.ok(monthDays({ year, month }).filter(Boolean).every(d => validDate(d!)));
  }
  assert.deepEqual(moveMonth({ year: 0, month: 0 }, -1), { year: 0, month: 0 });
  assert.deepEqual(moveMonth({ year: 9999, month: 11 }, 1), { year: 9999, month: 11 });
});
