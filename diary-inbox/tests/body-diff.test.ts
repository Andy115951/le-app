import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareDiaryBodies } from '../src/body-diff.ts';

test('comparison aligns unchanged lines between changes and reports both line numbers', () => {
  assert.deepEqual(compareDiaryBodies('开头\r\n第一段\r\n相同\r\n结尾', '开头\n新第一段\n相同\n新增🌿\n结尾'), {
    changes: [
      { beforeLine: 2, afterLine: 2, before: ['第一段'], after: ['新第一段'] },
      { beforeLine: 4, afterLine: 4, before: [], after: ['新增🌿'] }
    ],
    coarse: false
  });
  assert.deepEqual(compareDiaryBodies('甲\n乙\n\n丙', '甲\n\n丙').changes, [
    { beforeLine: 2, afterLine: 2, before: ['乙'], after: [] }
  ]);
  assert.deepEqual(compareDiaryBodies('甲\r\n乙', '甲\n乙').changes, []);
});

test('a long comparison bounds work and retains both differing blocks', () => {
  const before = Array.from({ length: 600 }, (_, index) => `Fictional before ${index}`);
  const after = Array.from({ length: 600 }, (_, index) => `Fictional after ${index}`);
  const wrap = (lines: string[]) => ['Shared opening', ...lines, 'Shared ending'].join('\n');
  assert.deepEqual(compareDiaryBodies(wrap(before), wrap(after)), {
    changes: [{ beforeLine: 2, afterLine: 2, before, after }],
    coarse: true
  });
});
