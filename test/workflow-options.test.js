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

test('tờ trình, hợp đồng, phụ lục: mặc định đính bản ký, duyệt trên hệ thống thì cần bước Phê duyệt', () => {
  const { REVIEW_TYPES, buildFlow, defaultSteps, permType } = require('../src/modules/workflow/engine');
  for (const type of REVIEW_TYPES) {
    assert.equal(permType(type), 'review_case');
    const steps = defaultSteps(type);
    assert.equal(validateSteps(type, steps, null, [], { approval: 'SYSTEM' }), null, type);
    const controlOnly = [{ ...steps[0], kind: 'CONTROL' }];
    assert.equal(validateSteps(type, controlOnly, null, [], null), null, type);
    assert.ok(validateSteps(type, controlOnly, null, [], { approval: 'SYSTEM' }), type);
    assert.ok(validateSteps(type, [{ ...steps[0], onlyNew: true }], null, [], null), type);
  }
  // Không rõ giá trị thì đi đủ mọi bước có ngưỡng.
  const tiers = [...defaultSteps('to_trinh'), { id: 's2', name: 'Lãnh đạo', role: 'EXECUTIVE', kind: 'APPROVE', minAmount: 100 }];
  assert.equal(buildFlow(tiers, { amount: Infinity }).length, 2);
  assert.equal(buildFlow(tiers, { amount: 100 }).length, 1);
});
