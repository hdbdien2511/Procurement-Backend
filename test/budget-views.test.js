const test = require('node:test');
const assert = require('node:assert/strict');
const { viewRestrictionOf, restrictionOf } = require('../src/modules/budget/scope');
const { partsOf, viewsOf } = require('../src/modules/budget/dashboard-rules');
const { diffPackages } = require('../src/modules/budget/package-rules');
const { stageOf } = require('../src/modules/budget/stage-rules');
const { dueParts } = require('../src/modules/budget/reminder-rules');

const assignments = [{ userId: 2, costCode: 'A', submittedAt: null }, { userId: 3, budgetLevel: 'HW', submittedAt: null }];
const user = (id, ...permissions) => ({ id, permissions });

test('chỉ người lập được ủy quyền bị giới hạn phần xem', () => {
  assert.deepEqual(viewRestrictionOf(assignments, user(2, 'budget_plan.view', 'budget_plan.edit')), [assignments[0]]);
  assert.deepEqual(viewRestrictionOf(assignments, user(9, 'budget_plan.view', 'budget_plan.edit')), []);
  // GĐĐH chỉ có quyền duyệt: phải xem đủ phiếu dù không được giao phần nào.
  assert.equal(viewRestrictionOf(assignments, user(5, 'budget_plan.view', 'budget_plan.approve')), null);
  assert.equal(viewRestrictionOf(assignments, user(6, 'budget_plan.view')), null);
  assert.equal(viewRestrictionOf(assignments, user(2, 'budget_plan.edit', 'budget_plan.assign')), null);
  assert.equal(viewRestrictionOf(assignments, user(2, 'budget_plan.edit'), true), null);
  // Quyền sửa vẫn giới hạn như cũ.
  assert.deepEqual(restrictionOf(assignments, user(5, 'budget_plan.approve')), []);
});

test('góc nhìn tổng quan theo vai trò', () => {
  assert.deepEqual(viewsOf(['budget_plan.edit', 'budget_plan.approve', 'budget_cycle.manage']), ['FAD']);
  assert.deepEqual(viewsOf(['budget_plan.edit', 'budget_plan.assign', 'budget_plan.approve']), ['LEADER']);
  assert.deepEqual(viewsOf(['budget_plan.view', 'budget_plan.edit']), ['DELEGATE']);
  assert.deepEqual(viewsOf(['budget_plan.view', 'budget_plan.approve']), ['DIRECTOR']);
  assert.deepEqual(viewsOf(['budget_plan.view', 'budget_package.decide']), ['SENIOR']);
  assert.deepEqual(viewsOf(['budget_plan.view']), ['VIEWER']);
});

test('việc được giao của tôi kèm hạn và số đã lập', () => {
  const plans = [{ id: 7, division: 'ITD', status: 'DRAFT', assignments: [{ userId: 2, costCode: 'A', dueAt: '2027-03-01' }, { userId: 3, costCode: 'B' }], lines: [{ costCode: 'A', amount: 5 }, { costCode: 'A', amount: 6 }, { costCode: 'B', amount: 100 }] }];
  assert.deepEqual(partsOf(plans, 2), [{ planId: 7, division: 'ITD', status: 'DRAFT', scope: 'A', dueAt: '2027-03-01', submitted: false, total: 11 }]);
});

test('so hai gói trình: dòng tăng, giảm, thêm, bỏ; dòng không đổi thì ẩn', () => {
  const line = (costCode, amount, expenseType = 'BAU') => ({ costCode, amount, expenseType });
  const d = diffPackages(
    [{ division: 'ITD', lines: [line('A', 100), line('B', 50), line('C', 10)] }],
    [{ division: 'ITD', lines: [line('A', 70), line('A', 50), line('B', 50), line('D', 5, 'NEW')] }],
  );
  assert.deepEqual(d.rows.map((r) => [r.costCode, r.expenseType, r.from, r.to, r.diff]), [['A', 'BAU', 100, 120, 20], ['C', 'BAU', 10, null, -10], ['D', 'NEW', null, 5, 5]]);
  assert.deepEqual([d.from, d.to, d.diff], [160, 175, 15]);
});

test('chặng 7 bước của phiếu', () => {
  const at = (status, extra) => stageOf({ status, ...extra })?.current;
  assert.equal(at('DRAFT', { fadDraft: true }), 1);
  assert.equal(at('RETURNED'), 3);
  assert.equal(at('PENDING'), 4);
  assert.equal(at('APPROVED'), 5);
  assert.deepEqual(stageOf({ status: 'APPROVED', pack: { status: 'PENDING', level: 'BOARD' } }), { current: 6, done: false, level: 'BOARD' });
  assert.equal(at('APPROVED', { pack: { status: 'REJECTED' } }), 5);
  assert.equal(at('APPROVED', { pack: { status: 'APPROVED' } }), 7);
  assert.equal(stageOf({ status: 'ACTIVE' }).done, true);
  assert.equal(stageOf({ status: 'CANCELLED' }), null);
});

test('nhắc hạn riêng: bỏ phần đã nộp và phần còn xa, gom theo người', () => {
  const part = (userId, costCode, dueAt, submittedAt = null) => ({ userId, costCode, dueAt, submittedAt });
  const due = dueParts([part(2, 'A', '2027-03-08'), part(2, 'B', '2027-03-02'), part(3, 'C', '2027-04-01'), part(4, 'D', '2027-03-01', 'x'), part(5, 'E', null)], '2027-03-06');
  assert.deepEqual(due, [{ userId: 2, parts: ['A', 'B'], dueAt: '2027-03-02', overdue: true }]);
});
