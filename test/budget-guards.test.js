const test = require('node:test');
const assert = require('node:assert/strict');
const { UNREADY_STATUSES } = require('../src/modules/budget/package-rules');
const { overlapping } = require('../src/modules/budget/scope');

test('phiếu bị từ chối được tính là Phòng ban còn thiếu khi lập gói trình', () => {
  assert.ok(UNREADY_STATUSES.includes('REJECTED'));
  assert.ok(!UNREADY_STATUSES.includes('APPROVED'));
  assert.ok(!UNREADY_STATUSES.includes('CANCELLED'));
});

const levels = new Map([['SW_1', 'Software'], ['SW_2', 'Software'], ['HW_1', 'Hardware']]);

test('không giao chồng Main Item và mã chi phí cho hai người', () => {
  const byLevel = [{ userId: 1, budgetLevel: 'Software' }];
  assert.ok(overlapping(byLevel, { userId: 2, costCode: 'SW_1' }, levels));
  assert.equal(overlapping(byLevel, { userId: 2, costCode: 'HW_1' }, levels), undefined);
  assert.equal(overlapping(byLevel, { userId: 2, budgetLevel: 'Hardware' }, levels), undefined);
  assert.equal(overlapping(byLevel, { userId: 1, costCode: 'SW_1' }, levels), undefined);

  const byCode = [{ userId: 1, costCode: 'SW_1' }];
  assert.ok(overlapping(byCode, { userId: 2, budgetLevel: 'Software' }, levels));
  assert.equal(overlapping(byCode, { userId: 2, costCode: 'SW_2' }, levels), undefined);
});

const { closeError } = require('../src/modules/budget/cycle-rules');
const { clashes } = require('../src/modules/budget/scope');

test('khóa kỳ bằng tay: chỉ kỳ đang mở và không có yêu cầu phát hành chờ duyệt', () => {
  assert.equal(closeError({ status: 'OPEN', request: null }), null);
  assert.equal(closeError({ status: 'DRAFT' }).code, 'BAD_STATE');
  assert.equal(closeError({ status: 'CLOSED' }).code, 'BAD_STATE');
  assert.equal(closeError({ status: 'OPEN', request: { by: 1 } }).code, 'PENDING_PUBLISH');
});

test('thu hồi khi giao lại: lấy đủ mọi phần đang trùng', () => {
  const codes = [{ userId: 1, costCode: 'SW_1' }, { userId: 2, costCode: 'SW_2' }, { userId: 3, costCode: 'HW_1' }];
  assert.equal(clashes(codes, { userId: 4, budgetLevel: 'Software' }, levels).length, 2);
});

test('kỳ đã khóa chỉ người có quyền sửa sau khóa mới ghi được', () => {
  const { lockedError } = require('../src/modules/budget/cycle-rules');
  const { SYSTEM_ROLES, PERMISSIONS } = require('../src/modules/identity/permissions');
  assert.strictEqual(lockedError('OPEN', false), null);
  assert.strictEqual(lockedError('CLOSED', true), null);
  assert.strictEqual(lockedError('CLOSED', false).code, 'CYCLE_LOCKED');
  assert.ok(SYSTEM_ROLES.ADMIN.permissions.includes('budget_locked.edit'));
  assert.ok(!SYSTEM_ROLES.SUPER_ADMIN.permissions.includes('budget_locked.edit'));
  assert.ok(PERMISSIONS.some((p) => p.code === 'budget_locked.edit' && p.grantable));
});
