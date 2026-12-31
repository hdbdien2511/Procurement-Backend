const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReference } = require('../src/modules/budget/reference-rules');

const code = (costCode, active = true) => ({ costCode, costName: costCode, budgetLevel: null, expenseType: 'BAU', active });

test('Phòng ban chưa khai mã thì kéo mọi mã đang dùng', () => {
  const rows = buildReference([code('A'), code('B'), code('OLD', false)], undefined, [], []);
  assert.deepEqual(rows.map((r) => `${r.costCode}|${r.expenseType}`), ['A|BAU', 'B|BAU', 'A|NEW', 'B|NEW']);
});

test('chỉ kéo mã của Phòng ban, nhưng vẫn giữ mã có số năm trước', () => {
  const rows = buildReference(
    [code('A'), code('B'), code('C'), code('OLD', false)],
    new Set(['A']),
    [{ costCode: 'C', amount: 50 }],
    [{ costCode: 'OLD', original: 100, adjust: -10 }],
  );
  assert.deepEqual(rows.map((r) => [r.costCode, r.expenseType, r.pickable, r.actual, r.original, r.adjust]), [
    ['A', 'BAU', true, 0, 0, 0],
    ['C', 'BAU', false, 50, 0, 0],
    ['OLD', 'BAU', false, 0, 100, -10],
    ['A', 'NEW', true, 0, 0, 0],
  ]);
});

test('số năm trước của BAU và NEW tách riêng, thực chi chỉ tính một lần', () => {
  const rows = buildReference(
    [code('A')],
    undefined,
    [{ costCode: 'A', amount: 30 }],
    [{ costCode: 'A', expenseType: 'BAU', original: 100, adjust: 0 }, { costCode: 'A', expenseType: 'NEW', original: 40, adjust: 5 }],
  );
  assert.deepEqual(rows.map((r) => [r.expenseType, r.actual, r.original, r.adjust]), [['BAU', 30, 100, 0], ['NEW', 0, 40, 5]]);
});
