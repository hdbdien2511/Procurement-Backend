const test = require('node:test');
const assert = require('node:assert');
const { planOptions, validateSteps } = require('../src/modules/workflow/engine');

const control = { id: 'a', name: 'Rà soát', role: 'FAD_BUDGET', kind: 'CONTROL', minAmount: null };
const check = (steps, options) => validateSteps('budget_plan', steps, ['FAD_BUDGET'], [], options);

test('mặc định phê duyệt bằng bản ký, không giới hạn vai trò lập', () => {
  assert.equal(planOptions(null).approval, 'SIGNED');
  assert.equal(planOptions(null).creatorRole, null);
  assert.equal(check([control], null), null);
});

test('phê duyệt trên hệ thống cần một bước Phê duyệt không điều kiện', () => {
  const system = { approval: 'SYSTEM' };
  assert.ok(check([control], system));
  assert.equal(check([control, { ...control, id: 'b', kind: 'APPROVE' }], system), null);
  assert.ok(check([control, { ...control, id: 'b', kind: 'APPROVE', minAmount: 100 }], system));
});
