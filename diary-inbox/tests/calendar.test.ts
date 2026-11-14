import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateInRange, dateMonth, dateRange, monthDays, monthRange, moveMonth } from '../src/calendar.ts';
import { validDate } from '../src/core.ts';

test('date ranges include both endpoints and accept reverse selection across years', () => {
  const range = dateRange('2025-01-02', '2024-12-30');
  assert.deepEqual(range, { start: '2024-12-30', end: '2025-01-02' });
  assert.equal(dateInRange('2024-12-29', range), false);
  assert.equal(dateInRange('2024-12-30', range), true);
  assert.equal(dateInRange('2025-01-01', range), true);
  assert.equal(dateInRange('2025-01-02', range), true);
  assert.equal(dateInRange('2025-01-03', range), false);
  assert.equal(dateInRange('2024-02-29', dateRange('2024-02-29', '2024-02-29')), true);
});

test('calendar preserves leap days and aligns Monday-first weeks', () => {
  const leap = monthDays(dateMonth('2024-02-29'));
  assert.equal(leap.slice(0, 3).every(d => d === null), true);
  assert.equal(leap.filter(Boolean).length, 29);
  assert.ok(leap.includes('2024-02-29'));
  assert.equal(monthDays(dateMonth('2025-02-01')).filter(Boolean).length, 28);
  assert.equal(leap.length % 7, 0);
});

test('month filtering uses calendar boundaries including leap days and four-digit years', () => {
  for (const [month, end] of [['0000-02', '29'], ['1900-02', '28'], ['2024-02', '29'], ['2026-04', '30'], ['9999-12', '31']]) {
    const start = `${month}-01`;
    assert.deepEqual(monthRange(dateMonth(start)), { start, end: `${month}-${end}` });
  }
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
