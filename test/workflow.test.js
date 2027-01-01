// Mẫu luồng theo phạm vi, điều kiện và hạn xử lý. Không cần npm install hay PostgreSQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_SLA_DAYS, addWorkingDays, advance, buildFlow, pickTemplate, validateSteps,
} = require('../src/modules/workflow/engine');

const step = (id, extra = {}) => ({ id, name: id, role: 'FAD_BUDGET', kind: 'APPROVE', minAmount: null, ...extra });
const tpl = (scopeType, scopeValue) => ({ scopeType, scopeValue, steps: [] });

test('chọn mẫu: Phòng ban, rồi Khối, rồi mặc định', () => {
  const all = [tpl('DEFAULT', ''), tpl('GROUP', 'Khối A'), tpl('DIVISION', 'ITD')];
  const pick = (ctx) => pickTemplate(all, ctx).scopeType;
  assert.equal(pick({ division: 'ITD', groupName: 'Khối A' }), 'DIVISION');
  assert.equal(pick({ division: 'HRD', groupName: 'Khối A' }), 'GROUP');
  assert.equal(pick({ division: 'HRD', groupName: null }), 'DEFAULT');
  assert.equal(pickTemplate([], { division: 'HRD' }), null);
});

test('điều kiện NEW, nhóm thẩm định và ngưỡng cộng dồn', () => {
  const steps = [step('new', { onlyNew: true }), step('it', { consultGroup: 'IT' }), step('big', { minAmount: 100 }), step('always')];
  const ids = (ctx) => buildFlow(steps, ctx).map((s) => s.id);
  assert.deepEqual(ids({ amount: 50 }), ['always']);
  assert.deepEqual(ids({ amount: 101, hasNew: true, consultGroups: ['IT'] }), ['new', 'it', 'big', 'always']);
  assert.deepEqual(ids({ amount: 1, consultGroups: ['HR'] }), ['always']);
});

test('bước có điều kiện đều lưu được, dữ liệu sai thì không', () => {
  const check = (list, type = 'budget_adjustment') => validateSteps(type, list, ['FAD_BUDGET'], ['IT']);
  assert.equal(check([step('a', { consultGroup: 'IT', kind: 'CONTROL' }), step('b')]), null);
  for (const extra of [{ onlyNew: true }, { consultGroup: 'IT' }, { optional: true }]) assert.equal(check([step('a', extra)]), null);
  assert.ok(check([step('a'), step('b', { consultGroup: 'XX' })]));
  assert.ok(check([step('a', { slaDays: 0 })]));
  assert.ok(validateSteps('supplier', [step('a'), step('b', { onlyNew: true })], ['FAD_BUDGET']));
  assert.equal(validateSteps('budget_plan', [step('a', { kind: 'CONTROL' })], ['FAD_BUDGET']), null);
});

test('hạn xử lý tính theo ngày làm việc giờ Việt Nam', () => {
  // Thứ Sáu 2027-01-01 10:00 giờ Việt Nam.
  const friday = new Date('2027-01-01T03:00:00Z');
  assert.equal(addWorkingDays(friday, 1).toISOString(), '2027-01-04T03:00:00.000Z');
  assert.equal(addWorkingDays(friday, 5).toISOString(), '2027-01-08T03:00:00.000Z');
  const flow = buildFlow([step('a'), step('b', { slaDays: 1 })], 1);
  assert.equal(flow[0].slaDays, DEFAULT_SLA_DAYS);
  assert.equal(advance(flow, 0, 9, null, friday).flow[1].dueAt, '2027-01-04T03:00:00.000Z');
});

test('phiếu bị trả lại được thay bằng phiếu mới, phiếu khác thì chặn', () => {
  const { planSlot } = require('../src/modules/budget/validate');
  assert.equal(planSlot(undefined), 'free');
  assert.equal(planSlot({ status: 'RETURNED' }), 'replace');
  for (const status of ['DRAFT', 'PENDING', 'CHO_KY', 'APPROVED', 'ACTIVE']) assert.equal(planSlot({ status }), 'taken');
  assert.equal(planSlot({ status: 'REJECTED' }), 'replace');
});

test('bước chỉ định người: chỉ người đó hoặc người được họ ủy quyền', () => {
  const flow = buildFlow([step('a', { kind: 'CONTROL', userId: 7 }), step('b', { userId: 8 })], 0);
  assert.equal(flow[0].userId, 7);
  const { evaluate } = require('../src/modules/workflow/engine');
  const user = (id, extra = {}) => ({ id, roles: ['FAD_BUDGET'], divisions: [], ...extra });
  const ctx = { creatorIds: [1], division: 'ITD' };
  assert.equal(evaluate(flow, 0, user(7), ctx).code, null);
  assert.equal(evaluate(flow, 0, user(8), ctx).code, 'FORBIDDEN_ROLE');
  const stand = user(9, { roles: [], delegations: [{ fromUserId: 7, role: 'FAD_BUDGET', divisions: [] }] });
  assert.deepEqual(evaluate(flow, 0, stand, ctx), { code: null, onBehalfOf: 7 });
  assert.equal(evaluate(flow, 1, stand, ctx).code, 'FORBIDDEN_ROLE');
});

test('chỉ định người: chỉ cho ngân sách và hồ sơ rà soát', () => {
  const two = [step('a', { userId: 7 }), step('b', { userId: 7 })];
  assert.equal(validateSteps('budget_plan', two, ['FAD_BUDGET']), null);
  assert.equal(validateSteps('budget_plan', [two[0], step('b', { userId: 8 })], ['FAD_BUDGET']), null);
  assert.ok(validateSteps('supplier', [step('a', { userId: 7 })], ['FAD_BUDGET']));
});

test('người được chỉ định duyệt được hồ sơ Phòng ban chưa được gán', () => {
  const { blockReason, isNamed } = require('../src/modules/workflow/engine');
  const user = { id: 7, roles: ['FAD_ACCOUNTANT'], divisions: [], globalRoles: [] };
  const ctx = { creatorIds: [1], division: 'ITD' };
  const open = [{ role: 'FAD_ACCOUNTANT' }];
  const named = [{ role: 'FAD_ACCOUNTANT', userId: 7 }];
  assert.equal(blockReason(open, 0, user, ctx), 'FORBIDDEN_SCOPE');
  assert.equal(blockReason(named, 0, user, ctx), null);
  assert.ok(isNamed(named, user) && !isNamed(open, user));
});

test('số bước đúng theo luồng: bước rà soát cấu hình được, không tính là bước phê duyệt', () => {
  const { buildFlow, defaultSteps, validateSteps } = require('../src/modules/workflow/engine');
  const steps = defaultSteps('hop_dong');
  assert.deepEqual(steps.filter((s) => s.part).map((s) => s.part), ['FINANCE', 'LEGAL']);
  assert.equal(buildFlow(steps, { amount: 1 }).length, 1);
  const finance = steps[0];
  assert.equal(validateSteps('hop_dong', [finance], [finance.role]), null);
  assert.ok(validateSteps('hop_dong', [finance, { ...finance, id: 'x' }], [finance.role]));
  assert.ok(validateSteps('supplier', [finance], [finance.role]));
});

test('trả về bước trước: bỏ kết quả từ bước đó, người cũ duyệt lại được', () => {
  const { sendBack, advance } = require('../src/modules/workflow/engine');
  const flow = [{ role: 'A', actorId: 1, at: 'x' }, { role: 'B', actorId: 2, at: 'x', onBehalfOf: 3 }, { role: 'C' }];
  const back = sendBack(flow, 1);
  assert.equal(back[0].actorId, 1);
  assert.equal(back[1].actorId, undefined);
  assert.equal(back[1].onBehalfOf, undefined);
  assert.ok(back[1].dueAt);
  assert.equal(advance(back, 1, 2).flow[1].actorId, 2);
});

test('nơi trả về đặt sẵn: theo bước đã cấu hình, không còn bước đó thì về người lập', () => {
  const { returnTarget, validateSteps } = require('../src/modules/workflow/engine');
  const flow = [{ id: 'a' }, { id: 'b', returnTo: 'CREATOR' }, { id: 'c', returnTo: 'a' }, { id: 'd', returnTo: 'x' }, { id: 'e' }];
  assert.equal(returnTarget(flow, 1, 0), null);
  assert.equal(returnTarget(flow, 2, 1), 0);
  assert.equal(returnTarget(flow, 3, 1), null);
  assert.equal(returnTarget(flow, 4, 2), 2);
  const step = { id: 's1', name: 'A', role: 'FAD_BUDGET', kind: 'APPROVE', minAmount: null };
  assert.match(validateSteps('budget_plan', [{ ...step, returnTo: 's2' }]), /nơi trả về/);
});

test('công tắc của bước: tự xử lý, duyệt tiếp, chỉnh số, mốc nhắc hạn', () => {
  const { adjustStep, evaluate, selfAllowed } = require('../src/modules/workflow/engine');
  const { deadlineKey } = require('../src/modules/budget/reminder-rules');
  const user = { id: 7, roles: ['FAD_BUDGET', 'BUDGET_OWNER'], divisions: ['ITD'] };
  const run = (steps, index, creatorIds = [1]) => evaluate(buildFlow(steps, 0), index, user, { creatorIds, division: 'ITD', type: 'budget_plan' }).code;
  assert.equal(run([step('a')], 0, [7]), 'SELF_APPROVAL');
  assert.equal(run([step('a', { allowSelf: true })], 0, [7]), null);
  assert.equal(run([step('a', { role: 'BUDGET_OWNER', kind: 'CONTROL', allowSelf: false })], 0, [7]), 'SELF_APPROVAL');
  assert.equal(selfAllowed('budget_plan', { role: 'BUDGET_OWNER', kind: 'CONTROL' }), true);
  const signed = (extra) => [{ role: 'FAD_BUDGET', actorId: 7 }, { role: 'FAD_BUDGET', ...extra }];
  const ctx = { creatorIds: [], division: 'ITD', type: 'budget_plan' };
  assert.equal(evaluate(signed({}), 1, user, ctx).code, 'ALREADY_APPROVED');
  assert.equal(evaluate(signed({ allowRepeat: true }), 1, user, ctx).code, null);
  assert.equal(adjustStep({ role: 'FAD_BUDGET' }), true);
  assert.equal(adjustStep({ role: 'FAD_BUDGET', canAdjust: false }), false);
  assert.equal(adjustStep({ role: 'APPROVER', canAdjust: true }), true);
  const [kept] = buildFlow([step('a', { deadlineKey: 'groupApproval' })], 0);
  assert.equal(deadlineKey({ status: 'PENDING', stepIndex: 0, flow: [kept] }), 'groupApproval');
});

test('bước chỉ định nhiều người: một trong số đó xử lý được, người khác thì không', () => {
  const flow = buildFlow([step('a', { userIds: [7, 8] })], 0);
  const { blockReason } = require('../src/modules/workflow/engine');
  assert.deepEqual(flow[0].userIds, [7, 8]);
  const user = (id) => ({ id, roles: ['FAD_BUDGET'], divisions: [] });
  const ctx = { creatorIds: [1], division: 'X', type: 'budget_plan', amount: 0 };
  assert.equal(blockReason(flow, 0, user(8), ctx), null);
  assert.equal(blockReason(flow, 0, user(9), ctx), 'FORBIDDEN_ROLE');
});
