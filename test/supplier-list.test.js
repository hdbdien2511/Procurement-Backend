const test = require('node:test');
const assert = require('node:assert/strict');
const { tally } = require('../src/modules/suppliers/list-rules');
const { buildFlow, defaultSteps, validateSteps } = require('../src/modules/workflow/engine');

const votes = (yes, no) => [...Array(yes).fill({ agree: true }), ...Array(no).fill({ agree: false })];

test('Ban mua sắm 4 người: cần 3 đồng ý; 2 phiếu chống là không thể đạt', () => {
  assert.equal(tally(4, votes(2, 0)).result, null);
  assert.equal(tally(4, votes(2, 1)).result, null);
  assert.equal(tally(4, votes(3, 1)).result, 'APPROVED');
  assert.equal(tally(4, votes(0, 2)).result, 'REJECTED');
  assert.equal(tally(4, votes(4, 0)).need, 3);
});

test('đúng 50% không được thông qua, số lẻ lấy quá bán', () => {
  assert.equal(tally(4, votes(2, 2)).result, 'REJECTED');
  assert.equal(tally(5, votes(3, 0)).result, 'APPROVED');
  assert.equal(tally(3, votes(1, 2)).result, 'REJECTED');
});

test('luồng mặc định: GĐNV, FAD, GĐĐH; không đặt ngưỡng tiền', () => {
  const steps = defaultSteps('supplier_list', 0);
  assert.deepEqual(buildFlow(steps, { amount: 0 }).map((s) => s.role), ['BUDGET_OWNER', 'FAD_BUDGET', 'GROUP_DIRECTOR']);
  assert.equal(validateSteps('supplier_list', steps), null);
  assert.match(validateSteps('supplier_list', [{ ...steps[0], minAmount: 100 }]), /ngưỡng/);
  assert.match(validateSteps('supplier_list', [{ ...steps[0], onlyNew: true }]), /ngân sách/);
});
