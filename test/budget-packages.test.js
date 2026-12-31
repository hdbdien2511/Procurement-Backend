const test = require('node:test');
const assert = require('node:assert/strict');
const { decide, mayDecide } = require('../src/modules/budget/package-rules');
const { routes, allows } = require('./harness');

const pack = (level, status = 'PENDING') => ({ level, status });
const approve = (level) => ({ level, decision: 'APPROVE' });

test('NS-AC-06: phải đi đúng thứ tự CEO, HĐQT, ĐHĐCĐ', () => {
  assert.deepEqual(decide(pack('CEO'), approve('CEO')), { status: 'PENDING', level: 'BOARD' });
  assert.deepEqual(decide(pack('BOARD'), approve('BOARD')), { status: 'PENDING', level: 'AGM' });
  assert.deepEqual(decide(pack('AGM'), approve('AGM')), { status: 'APPROVED', level: 'AGM' });
  assert.equal(decide(pack('CEO'), approve('BOARD')).error.code, 'LEVEL_ORDER');
  assert.equal(decide(pack('AGM', 'APPROVED'), approve('AGM')).error.code, 'BAD_STATE');
});

test('NS-AC-05: từ chối phải có lý do; trả về Phòng ban phải chọn Phòng ban', () => {
  const reject = (extra) => decide(pack('BOARD'), { level: 'BOARD', decision: 'REJECT', ...extra });
  assert.equal(reject({}).error.code, 'REASON_REQUIRED');
  assert.equal(reject({ reason: 'x', returnTo: 'DIVISION' }).error.code, 'DIVISION_REQUIRED');
  assert.deepEqual(reject({ reason: 'x', returnTo: 'FAD' }), { status: 'REJECTED', level: 'BOARD' });
});

test('chỉ người được phân quyền mới lập gói, ghi quyết định', () => {
  const route = (path) => routes.find((r) => r.method === 'POST' && r.path === path);
  const user = (permissions) => ({ permissions });
  assert.ok(allows(route('/api/budget-packages'), user(['budget_package.manage'])));
  assert.ok(!allows(route('/api/budget-packages'), user(['budget_package.decide'])));
  assert.ok(allows(route('/api/budget-packages/:id/decisions'), user(['budget_package.decide'])));
  assert.ok(!allows(route('/api/budget-packages/:id/decisions'), user(['budget_package.manage', 'budget_plan.apply'])));
});

test('CEO, HĐQT, ĐHĐCĐ chỉ ghi quyết định của cấp mình; FAD ghi được mọi cấp', () => {
  const user = (...roles) => ({ roles, rolePerms: Object.fromEntries(roles.map((r) => [r, ['budget_package.decide']])) });
  assert.ok(mayDecide(user('CEO'), 'CEO'));
  assert.ok(!mayDecide(user('CEO'), 'BOARD'));
  assert.ok(mayDecide(user('FAD_BUDGET'), 'AGM'));
  assert.ok(mayDecide(user('CEO', 'FAD_BUDGET'), 'AGM'));
});
