import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reminderMinute, reminderTime } from '../src/reminder.ts';

test('daily reminder times validate the local 24-hour clock and normalize fullwidth input', () => {
  assert.equal(reminderMinute('00:00'), 0);
  assert.equal(reminderMinute(' ９：０５ '), 545);
  assert.equal(reminderMinute('23:59'), 1439);
  for (const invalid of ['', '24:00', '21:60', '21:0', '2:30 pm', '1.5:00', '-1:00']) {
    assert.equal(reminderMinute(invalid), null);
  }
  for (const minute of [0, 545, 1439]) assert.equal(reminderMinute(reminderTime(minute)), minute);
});
