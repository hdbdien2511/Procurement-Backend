const test = require('node:test');
const assert = require('node:assert');
const { planOptions, validateSteps } = require('../src/modules/workflow/engine');

const control = { id: 'a', name: 'Rà soát', role: 'FAD_BUDGET', kind: 'CONTROL', minAmount: null };
const check = (steps) => validateSteps('budget_plan', steps, ['FAD_BUDGET'], []);

test('mặc định duyệt trên hệ thống, không giới hạn vai trò lập', () => {
  assert.equal(planOptions(null).approval, 'SYSTEM');
  assert.equal(planOptions(null).creatorRole, null);
  assert.ok(check([control], null));
});

test('phê duyệt cần một bước Phê duyệt không điều kiện', () => {
  assert.ok(check([control]));
  assert.equal(check([control, { ...control, id: 'b', kind: 'APPROVE' }]), null);
  assert.ok(check([control, { ...control, id: 'b', kind: 'APPROVE', minAmount: 100 }]));
});

test('tờ trình, hợp đồng, phụ lục: bước phê duyệt là tùy chọn, được để trống', () => {
  const { REVIEW_TYPES, buildFlow, defaultSteps, permType } = require('../src/modules/workflow/engine');
  for (const type of REVIEW_TYPES) {
    assert.equal(permType(type), 'review_case');
    const steps = defaultSteps(type);
    assert.equal(validateSteps(type, steps, null, []), null, type);
    assert.equal(validateSteps(type, [{ ...steps[0], kind: 'CONTROL' }], null, []), null, type);
    assert.equal(validateSteps(type, [], null, []), null, type);
    assert.ok(validateSteps(type, [{ ...steps[0], onlyNew: true }], null, []), type);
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
  assert.equal(check([yes, no]), null);
  assert.ok(check([yes, { ...no, maxAmount: 50 }]));
  assert.ok(check([{ ...yes, maxAmount: 50 }]));
  assert.deepEqual(buildFlow([yes, no], 100).map((s) => s.id), ['n']);
  assert.deepEqual(buildFlow([yes, no], 101).map((s) => s.id), ['y']);
});

test('ký ngoài: chỉ bước được bật, hai người khác nhau, không phải người lập', () => {
  const { buildFlow, blockReason, confirmExternal, externalBlock, setExternal } = require('../src/modules/workflow/engine');
  const step = { ...control, kind: 'APPROVE', externalRole: 'FAD_BUDGET' };
  assert.equal(check([step]), null);
  assert.ok(check([{ ...step, externalRole: 'BMS_MANAGER' }]));
  assert.ok(check([{ ...control, externalRole: 'FAD_BUDGET' }, { ...step, id: 'b' }]));
  const flow = buildFlow([step], 1);
  const user = (id) => ({ id, roles: ['FAD_BUDGET'], divisions: [] });
  const ctx = (phase) => ({ creatorIds: [9], division: 'D1', phase });
  assert.equal(externalBlock(buildFlow([{ ...step, externalRole: null }], 1), 0, user(1), ctx('record')), 'EXTERNAL_OFF');
  assert.equal(externalBlock(flow, 0, user(9), ctx('record')), 'SELF_APPROVAL');
  assert.equal(externalBlock(flow, 0, user(1), ctx('record')), null);
  assert.equal(externalBlock(flow, 0, user(2), ctx('confirm')), 'NO_EVIDENCE');
  const pending = setExternal(flow, 0, { recordedBy: 1, signer: 'A' });
  assert.equal(blockReason(pending, 0, user(2), ctx()), 'PENDING_EVIDENCE');
  assert.equal(externalBlock(pending, 0, user(1), ctx('confirm')), 'SAME_PERSON');
  assert.equal(externalBlock(pending, 0, user(2), ctx('confirm')), null);
  const done = confirmExternal(pending, 0, 2);
  assert.ok(done.done);
  assert.equal(done.flow[0].external.confirmedBy, 2);
  assert.equal(setExternal(pending, 0, null)[0].external, undefined);
});

test('cách xử lý khi không đồng ý theo từng bước', () => {
  const { buildFlow, failAllowed } = require('../src/modules/workflow/engine');
  assert.ok(failAllowed({}, 'REJECT') && failAllowed({}, 'RETURN'));
  assert.ok(!failAllowed({ onFail: 'RETURN' }, 'REJECT'));
  assert.equal(buildFlow([{ ...control, onFail: 'REJECT' }], 1)[0].onFail, 'REJECT');
  assert.equal(check([{ ...control, kind: 'APPROVE', onFail: 'REJECT' }]), null);
  assert.ok(validateSteps('supplier', [{ ...control, role: 'APPROVER', kind: 'APPROVE', onFail: 'RETURN' }]));
});
