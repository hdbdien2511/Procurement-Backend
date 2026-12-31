const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize } = require('../src/modules/budget/dashboard-rules');
const { lineHistory } = require('../src/modules/budget/history-rules');

const line = (costCode, amount, budgetLevel = 'SW') => ({ costCode, budgetLevel, amount });
const plan = (over) => ({
  id: 1, division: 'ITD', status: 'DRAFT', lines: [], actuals: [], missingNotes: 0, evidence: 0, assignments: [], restriction: null, ...over,
});

test('chỉ số tổng: chênh lệch, hồ sơ đã nộp, bị trả lại, thiếu minh chứng, tiến độ ủy quyền', () => {
  const s = summarize([
    plan({ status: 'PENDING', lines: [line('A', 150)], actuals: [line('A', 100)], evidence: 2, assignments: [{ submittedAt: 'x' }, {}] }),
    plan({ id: 2, division: 'HRM', status: 'RETURNED', lines: [line('B', 20, 'HW')], actuals: [line('B', 80, 'HW')], missingNotes: 3 }),
  ]);
  assert.equal(s.total, 170);
  assert.equal(s.actual, 180);
  assert.equal(s.changePct, -5.6);
  assert.deepEqual([s.submitted, s.returned, s.missingNotes, s.withoutEvidence, s.parts, s.partsSubmitted], [1, 1, 3, 1, 2, 1]);
  assert.deepEqual(s.up.map((x) => [x.name, x.diff]), [['SW', 50]]);
  assert.deepEqual(s.down.map((x) => [x.name, x.diff]), [['HW', -60]]);
});

test('người được giao chỉ thấy số thuộc phần mình', () => {
  const s = summarize([plan({
    lines: [line('A', 150), line('B', 999, 'HW')], actuals: [line('A', 100), line('B', 500, 'HW')],
    restriction: [{ costCode: 'A' }],
  })]);
  assert.deepEqual([s.total, s.actual], [150, 100]);
});

test('lịch sử ghi giá trị cũ và mới, bỏ dòng không đổi, lọc theo phạm vi', () => {
  const before = { lines: [line('A', 100), line('B', 50, 'HW'), line('C', 1)] };
  const after = { lines: [line('A', 120), line('B', 50, 'HW'), line('D', 5)] };
  const entries = [{ action: 'PLAN_UPDATE', before, after }, { action: 'PLAN_UPDATE', before: after, after }];
  const all = lineHistory(entries, null);
  assert.equal(all.length, 1);
  assert.deepEqual(all[0].changes.map((c) => [c.costCode, c.oldAmount, c.newAmount]), [['A', 100, 120], ['C', 1, null], ['D', null, 5]]);
  assert.deepEqual(lineHistory(entries, [{ costCode: 'A' }])[0].changes.map((c) => c.costCode), ['A']);
  assert.deepEqual(lineHistory(entries, []), []);
});
