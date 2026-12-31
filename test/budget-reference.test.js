const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReference } = require('../src/modules/budget/reference-rules');

const code = (costCode, active = true) => ({ costCode, costName: costCode, budgetLevel: null, expenseType: 'BAU', active });

test('Phòng ban chưa khai mã thì kéo mọi mã đang dùng', () => {
  const rows = buildReference([code('A'), code('B'), code('OLD', false)], undefined, [], []);
  assert.deepEqual(rows.map((r) => r.costCode), ['A', 'B']);
});

test('chỉ kéo mã của Phòng ban, nhưng vẫn giữ mã có số năm trước', () => {
  const rows = buildReference(
    [code('A'), code('B'), code('C'), code('OLD', false)],
    new Set(['A']),
    [{ costCode: 'C', amount: 50 }],
    [{ costCode: 'OLD', original: 100, adjust: -10 }],
  );
  assert.deepEqual(rows.map((r) => [r.costCode, r.pickable, r.actual, r.original, r.adjust]), [
    ['A', true, 0, 0, 0],
    ['C', false, 50, 0, 0],
    ['OLD', false, 0, 100, -10],
  ]);
});
