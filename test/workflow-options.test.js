const test = require('node:test');
const assert = require('node:assert');
const { planOptions, validateSteps } = require('../src/modules/workflow/engine');

const control = { id: 'a', name: 'Rà soát', role: 'FAD_BUDGET', kind: 'CONTROL', minAmount: null };
const check = (steps, options) => validateSteps('budget_plan', steps, ['FAD_BUDGET'], [], options);

test('mặc định duyệt trên hệ thống, đính bản ký chỉ khi bật, không giới hạn vai trò lập', () => {
  assert.equal(planOptions(null).approval, 'SYSTEM');
  assert.equal(planOptions(null).creatorRole, null);
  assert.ok(check([control], null));
  assert.equal(check([control], { approval: 'SIGNED' }), null);
});

test('phê duyệt trên hệ thống cần một bước Phê duyệt không điều kiện', () => {
  const system = { approval: 'SYSTEM' };
  assert.ok(check([control], system));
  assert.equal(check([control, { ...control, id: 'b', kind: 'APPROVE' }], system), null);
  assert.ok(check([control, { ...control, id: 'b', kind: 'APPROVE', minAmount: 100 }], system));
});

test('tờ trình, hợp đồng, phụ lục: bật bản ký thì không bắt buộc bước Phê duyệt', () => {
  const { REVIEW_TYPES, buildFlow, defaultSteps, permType } = require('../src/modules/workflow/engine');
  for (const type of REVIEW_TYPES) {
    assert.equal(permType(type), 'review_case');
    const steps = defaultSteps(type);
    assert.equal(validateSteps(type, steps, null, [], { approval: 'SYSTEM' }), null, type);
    const controlOnly = [{ ...steps[0], kind: 'CONTROL' }];
    assert.equal(validateSteps(type, controlOnly, null, [], { approval: 'SIGNED' }), null, type);
    assert.ok(validateSteps(type, controlOnly, null, [], null), type);
    assert.ok(validateSteps(type, [{ ...steps[0], onlyNew: true }], null, [], null), type);
  }
  // Không rõ giá trị thì đi đủ mọi bước có ngưỡng.
  const tiers = [...defaultSteps('to_trinh'), { id: 's2', name: 'Lãnh đạo', role: 'EXECUTIVE', kind: 'APPROVE', minAmount: 100 }];
  assert.equal(buildFlow(tiers, { amount: Infinity }).length, 2);
  assert.equal(buildFlow(tiers, { amount: 100 }).length, 1);
});

test('rẽ nhánh theo số tiền: hai nhánh bù nhau thì hợp lệ, mỗi hồ sơ đi đúng một nhánh', () => {
  const { buildFlow } = require('../src/modules/workflow/engine');
  const yes = { id: 'y', name: 'Yes', role: 'FAD_BUDGET', kind: 'APPROVE', minAmount: 100 };
  const no = { id: 'n', name: 'No', role: 'FAD_BUDGET', kind: 'APPROVE', minAmount: null, maxAmount: 100 };
  assert.equal(check([yes, no], { approval: 'SYSTEM' }), null);
  assert.ok(check([yes, { ...no, maxAmount: 50 }], { approval: 'SYSTEM' }));
  assert.ok(check([{ ...yes, maxAmount: 50 }], { approval: 'SIGNED' }));
  assert.deepEqual(buildFlow([yes, no], 100).map((s) => s.id), ['n']);
  assert.deepEqual(buildFlow([yes, no], 101).map((s) => s.id), ['y']);
});

test('cách xử lý khi không đồng ý theo từng bước', () => {
  const { buildFlow, failAllowed } = require('../src/modules/workflow/engine');
  assert.ok(failAllowed({}, 'REJECT') && failAllowed({}, 'RETURN'));
  assert.ok(!failAllowed({ onFail: 'RETURN' }, 'REJECT'));
  assert.equal(buildFlow([{ ...control, onFail: 'REJECT' }], 1)[0].onFail, 'REJECT');
  assert.equal(check([{ ...control, onFail: 'REJECT' }], { approval: 'SIGNED' }), null);
  assert.ok(validateSteps('supplier', [{ ...control, role: 'APPROVER', kind: 'APPROVE', onFail: 'RETURN' }]));
});
