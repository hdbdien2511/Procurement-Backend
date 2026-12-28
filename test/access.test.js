// Chạy: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { allows, isProtected, routes } = require('./harness');
const { ADMIN, PERMISSIONS, SUPER_ADMIN, buildAccess, validateGrant } = require('../src/auth/permissions');
const { evaluate } = require('../src/workflow/engine');
const baseline = require('./baseline-roles.json');

const sql = fs.readFileSync(path.join(__dirname, '../migrations/006_rbac.sql'), 'utf8');
const GRANTS = {};
for (const [, permission, list] of sql.matchAll(/\('([a-z_]+\.[a-z]+)', ARRAY\[([^\]]+)\]\)/g)) {
  for (const code of list.match(/[A-Z_0-9]+/g)) (GRANTS[code] ||= []).push(permission);
}
const flags = (column) => sql.match(new RegExp(`SET ${column} = true WHERE code (?:IN )?=? ?\\(?([^;]+?)\\)?;`))[1].match(/[A-Z_0-9]+/g);
const role = (code, extra = {}) => ({
  code, readAll: flags('read_all').includes(code), writeAll: flags('write_all').includes(code),
  permissions: GRANTS[code] || [], limits: {}, ...extra,
});
const user = (id, codes, divisions = [], delegations = [], extra = {}) => ({
  id, roles: codes, divisions, ...buildAccess(codes.map((c) => role(c, extra[c])), delegations),
});
const allowed = (code) => routes.filter(isProtected)
  .filter((r) => allows(r, user(1, [code]))).map((r) => `${r.method} ${r.path}`);

const BUSINESS = [...new Set(Object.values(baseline).flat())].filter((r) => r !== 'SYSTEM_ADMIN')
  .concat(['FAD_CHECKER_1', 'FAD_TREASURY', 'LEGAL_REVIEWER', 'SUPPLIER_USER']);
// Route mới, không có trong mốc cũ.
const isNew = (key) => !(key in baseline);

test('migration: mọi quyền cấp cho vai trò cũ đều hợp lệ', () => {
  assert.ok(Object.keys(GRANTS).length >= 9);
  for (const [code, list] of Object.entries(GRANTS)) assert.equal(validateGrant(list), null, code);
});

test('vai trò nghiệp vụ gọi được đúng các route như trước', () => {
  for (const code of BUSINESS) {
    const before = Object.keys(baseline).filter((k) => baseline[k].length === 16 || baseline[k].includes(code));
    const after = allowed(code).filter((k) => !isNew(k));
    assert.deepEqual(after.sort(), before.sort(), code);
  }
});

const open = Object.keys(baseline).filter((k) => baseline[k].length === 16);
const extra = (code) => allowed(code).filter((k) => !open.includes(k)).sort();

test('SUPER_ADMIN chỉ có việc CNTT', () => {
  assert.deepEqual(extra(SUPER_ADMIN), [
    'DELETE /api/admin/users/:id', 'DELETE /api/announcements/:id', 'DELETE /api/feedback/:id',
    'GET /api/admin/users', 'GET /api/audit', 'GET /api/monitoring', 'POST /api/admin/users', 'POST /api/admin/users/:id/password',
    'POST /api/announcements', 'PUT /api/admin/users/:id', 'PUT /api/announcements/:id', 'PUT /api/feedback/:id',
  ]);
});

test('ADMIN cấu hình nghiệp vụ, chỉ xem hồ sơ, không quản lý tài khoản', () => {
  const list = extra(ADMIN);
  for (const k of ['PUT /api/admin/users/:id/access', 'POST /api/admin/roles', 'PUT /api/admin/workflows/:type', 'GET /api/budget-plans']) {
    assert.ok(list.includes(k), k);
  }
  for (const k of ['POST /api/admin/users', 'POST /api/admin/users/:id/password', 'POST /api/budget-plans',
    'POST /api/budget-plans/:id/decision', 'POST /api/budget-adjustments', 'POST /api/budget-adjustments/:id/decision',
    'POST /api/suppliers', 'POST /api/suppliers/:id/decision', 'POST /api/budget-ledger/reserve', 'POST /api/delegations']) {
    assert.ok(!list.includes(k), k);
  }
});

test('vai trò hệ thống không nhận quyền nghiệp vụ dù DB hoặc ủy quyền nói khác', () => {
  for (const code of [SUPER_ADMIN, ADMIN]) {
    const got = [{ fromUserId: 9, role: role('FAD_BUDGET'), divisions: [] }];
    const u = { id: 1, roles: [code, 'FAD_BUDGET'], ...buildAccess([role(code), role('FAD_BUDGET')], got) };
    assert.ok(!u.permissions.some((p) => /\.(approve|edit|create|import|post)$/.test(p)), code);
    assert.equal(evaluate([{ role: 'FAD_BUDGET' }], 0, u, { creatorIds: [], type: 'budget_plan' }).code, 'FORBIDDEN_ROLE');
  }
});

test('không cấp được quyền hệ thống hay cấu hình cho vai trò nghiệp vụ', () => {
  for (const p of PERMISSIONS.filter((x) => !x.grantable)) assert.ok(validateGrant([p.code]), p.code);
  assert.ok(validateGrant(['budget_plan.approve']), 'duyệt phải kèm xem');
});

const flow = [{ role: 'BUDGET_OWNER' }, { role: 'FAD_BUDGET' }];
const ctx = { creatorIds: [5], division: 'IT', type: 'budget_plan' };

test('duyệt theo vai trò và Khối', () => {
  assert.equal(evaluate(flow, 0, user(1, ['BUDGET_OWNER'], ['IT']), ctx).code, null);
  assert.equal(evaluate(flow, 0, user(1, ['BUDGET_OWNER'], ['KD']), ctx).code, 'FORBIDDEN_SCOPE');
  assert.equal(evaluate(flow, 0, user(5, ['BUDGET_OWNER'], ['IT']), ctx).code, 'SELF_APPROVAL');
});

test('bỏ quyền duyệt của vai trò thì bước của vai trò đó bị từ chối', () => {
  const u = user(1, ['BUDGET_OWNER', 'APPROVER'], ['IT'], [], { BUDGET_OWNER: { permissions: ['budget_plan.view'] } });
  assert.equal(evaluate(flow, 0, u, ctx).code, 'FORBIDDEN_ROLE');
});

test('hạn mức chỉ chặn khi phê duyệt', () => {
  const u = user(1, ['BUDGET_OWNER'], ['IT'], [], { BUDGET_OWNER: { limits: { budget_plan: 100 } } });
  assert.equal(evaluate(flow, 0, u, { ...ctx, amount: 101 }).code, 'OVER_LIMIT');
  assert.equal(evaluate(flow, 0, u, { ...ctx, amount: 100 }).code, null);
  assert.equal(evaluate(flow, 0, u, ctx).code, null);
});

test('ủy quyền: duyệt thay trong Khối của người ủy quyền, không thêm quyền lập', () => {
  const got = [{ fromUserId: 7, role: role('BUDGET_OWNER'), divisions: ['IT'] }];
  const u = user(1, ['BMS_OFFICER'], [], got);
  assert.deepEqual(evaluate(flow, 0, u, ctx), { code: null, onBehalfOf: 7 });
  assert.equal(evaluate(flow, 0, u, { ...ctx, division: 'KD' }).code, 'FORBIDDEN_SCOPE');
  assert.equal(evaluate(flow, 0, u, { ...ctx, creatorIds: [7] }).code, 'SELF_APPROVAL');
  assert.equal(evaluate(flow, 0, u, { ...ctx, creatorIds: [1] }).code, 'SELF_APPROVAL');
  assert.ok(u.permissions.includes('budget_plan.approve'));
  assert.ok(!u.permissions.includes('budget_plan.edit'));
  assert.ok(!u.permissions.includes('budget_ledger.view'));
  assert.deepEqual(u.divisions, []);
  assert.deepEqual(u.delegatedDivisions, ['IT']);
});

test('một người không duyệt hai bước, kể cả qua ủy quyền', () => {
  const got = [{ fromUserId: 7, role: role('FAD_BUDGET'), divisions: [] }];
  const u = user(1, ['BUDGET_OWNER'], ['IT'], got);
  assert.equal(evaluate([{ role: 'BUDGET_OWNER', actorId: 1 }, flow[1]], 1, u, ctx).code, 'ALREADY_APPROVED');
  assert.equal(evaluate([{ role: 'BUDGET_OWNER', actorId: 7 }, flow[1]], 1, u, ctx).code, 'ALREADY_APPROVED');
  const delegator = user(7, ['FAD_BUDGET']);
  assert.equal(evaluate([{ role: 'BUDGET_OWNER', actorId: 1, onBehalfOf: 7 }, flow[1]], 1, delegator, ctx).code, 'ALREADY_APPROVED');
});
