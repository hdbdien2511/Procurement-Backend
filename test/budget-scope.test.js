const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, inScope, missingNotes, restrictionOf } = require('../src/modules/budget/scope');
const { evaluate, buildFlow, defaultSteps } = require('../src/modules/workflow/engine');

const user = (id, permissions) => ({ id, permissions });
const assignments = [{ userId: 2, budgetLevel: '01. Phần mềm' }, { userId: 3, costCode: 'HW_1' }];

test('NS-AC-01: người được giao chỉ đụng được dòng trong phần mình', () => {
  const mine = restrictionOf(assignments, user(2, ['budget_plan.edit']));
  assert.ok(inScope(mine, { costCode: 'SW_1', budgetLevel: '01. Phần mềm' }));
  assert.ok(!inScope(mine, { costCode: 'HW_1', budgetLevel: '02. Phần cứng' }));
  // Người không được giao gì không sửa được dòng nào khi phiếu đã giao việc.
  assert.deepEqual(restrictionOf(assignments, user(9, ['budget_plan.edit'])), []);
});

test('phiếu chưa giao việc, người giao việc và FAD sửa được cả phiếu', () => {
  assert.equal(restrictionOf([], user(9, [])), null);
  assert.equal(restrictionOf(assignments, user(1, ['budget_plan.assign'])), null);
  assert.equal(restrictionOf(assignments, user(1, ['budget_plan.apply'])), null);
});

test('NS-AC-02: lệch quá ngưỡng hoặc mã mới phải diễn giải, báo đúng dòng', () => {
  const lines = [
    { costCode: 'A', amount: 110 }, { costCode: 'B', amount: 60 }, { costCode: 'B', amount: 60, justification: 'mở rộng' },
    { costCode: 'C', amount: 5 },
  ];
  const rows = compare(lines, new Map([['A', 100], ['B', 100]]), 10);
  assert.deepEqual(rows.map((r) => [r.costCode, r.changePct, r.needsNote]), [['A', 10, false], ['B', 20, true], ['C', null, true]]);
  assert.deepEqual(missingNotes(lines, rows), [2, 4]);
  assert.deepEqual(missingNotes(lines, rows, (l) => l.costCode === 'C'), [4]);
});

test('NS-AC-04: GĐNV tự nhập vẫn xác nhận được bước mình, không duyệt được bước FAD, GĐĐH', () => {
  const flow = buildFlow(defaultSteps('budget_plan'), 1);
  const ctx = { creatorIds: [1], division: 'IT', type: 'budget_plan' };
  const holder = (role) => ({ id: 1, roles: [role], divisions: ['IT'], rolePerms: { [role]: ['budget_plan.approve'] }, globalRoles: [] });
  assert.equal(evaluate(flow, 0, holder('BUDGET_OWNER'), ctx).code, null);
  assert.equal(evaluate(flow, 1, holder('FAD_BUDGET'), ctx).code, 'SELF_APPROVAL');
  assert.equal(evaluate(flow, 2, holder('GROUP_DIRECTOR'), ctx).code, 'SELF_APPROVAL');
});
