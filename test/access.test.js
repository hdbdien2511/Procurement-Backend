// Chạy: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { allows, isProtected, routes } = require('./harness');
const { ADMIN, PERMISSIONS, SUPER_ADMIN, buildAccess, validateGrant } = require('../src/modules/identity/permissions');
const { APPROVER_ROLES, evaluate } = require('../src/modules/workflow/engine');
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
    'DELETE /api/admin/users/:id', 'DELETE /api/announcements/:id', 'DELETE /api/catalog/groups/:name', 'DELETE /api/feedback/:id',
    'GET /api/admin/users', 'GET /api/audit', 'GET /api/deploy', 'GET /api/monitoring', 'GET /api/review/mail-settings', 'GET /api/roadmap', 'POST /api/admin/users', 'POST /api/admin/users/:id/password',
    'POST /api/announcements', 'POST /api/catalog/groups', 'POST /api/deploy', 'POST /api/feedback/:id/actions', 'POST /api/review/mail-settings/poll', 'POST /api/review/mail-settings/test',
    'POST /api/review/mail-settings/test-send', 'POST /api/roadmap/file', 'POST /api/roadmap/marks', 'PUT /api/admin/users/:id', 'PUT /api/announcements/:id', 'PUT /api/feedback/:id',
    'PUT /api/review/mail-settings',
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
    // Ngoại lệ duy nhất (chủ dự án, 2027-01-01): ADMIN sửa được phiếu chưa áp dụng của kỳ đã khóa.
    const exception = code === ADMIN ? ['budget_locked.edit'] : [];
    assert.deepEqual(u.permissions.filter((p) => /\.(approve|edit|create|import|post)$/.test(p)), exception, code);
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

const { buildFlow, defaultSteps, validateSteps, withKinds } = require('../src/modules/workflow/engine');
const { APPROVE_TYPES } = require('../src/modules/identity/permissions');

const step = (id, kind, minAmount = null, role = 'FAD_BUDGET') => ({ id, name: id, role, kind, minAmount });

test('ADMIN tự quyết cấu trúc luồng, chỉ chặn dữ liệu sai', () => {
  assert.equal(validateSteps('budget_plan', [step('a', 'CONTROL'), step('b', 'APPROVE')]), null);
  assert.equal(validateSteps('budget_adjustment', [step('a', 'CONTROL'), step('b', 'APPROVE', 100)]), null);
  assert.equal(validateSteps('budget_adjustment', [step('a', 'CONTROL')]), null);
  assert.ok(validateSteps('budget_plan', [step('a', undefined)]));
});

test('đánh giá NCC không đặt ngưỡng số tiền', () => {
  const s = (minAmount) => step('a', 'APPROVE', minAmount, 'BMS_MANAGER');
  assert.equal(validateSteps('supplier_evaluation', [s(null)]), null);
  assert.ok(validateSteps('supplier_evaluation', [s(null), { ...s(5), id: 'b' }]));
});

test('luồng mặc định hợp lệ, số tiền khác nhau đi các bước khác nhau', () => {
  for (const type of APPROVE_TYPES) assert.equal(validateSteps(type, defaultSteps(type, 100)), null, type);
  const steps = defaultSteps('supplier', 100);
  assert.deepEqual(buildFlow(steps, 100).map((s) => s.id), ['s1']);
  assert.deepEqual(buildFlow(steps, 101).map((s) => s.id), ['s1', 's2']);
  assert.equal(buildFlow(steps, 101)[0].kind, 'APPROVE');
});

test('phiếu dự toán: GĐNV, FAD rà soát rồi GĐĐH phê duyệt', () => {
  const flow = buildFlow(defaultSteps('budget_plan'), 1);
  assert.deepEqual(flow.map((s) => [s.role, s.kind, !!s.optional]), [
    ['BUDGET_OWNER', 'CONTROL', false], ['FAD_BUDGET', 'APPROVE', false], ['GROUP_DIRECTOR', 'APPROVE', true],
  ]);
});

test('cấu hình cũ chưa có kind: bước cuối và bước không ngưỡng sau cùng là Phê duyệt', () => {
  const kinds = (list) => withKinds(list).map((s) => s.kind);
  assert.deepEqual(kinds([{ minAmount: null }, { minAmount: null }]), ['CONTROL', 'APPROVE']);
  assert.deepEqual(kinds([{ minAmount: null }, { minAmount: 5 }]), ['APPROVE', 'APPROVE']);
  assert.deepEqual(kinds([{}, {}, {}]), ['CONTROL', 'CONTROL', 'APPROVE']);
});

const sql7 = ['007_budget_type_supplier_eval.sql', '010_budget_apply_versions.sql', '011_supplier_divisions.sql']
  .map((f) => fs.readFileSync(path.join(__dirname, '../migrations', f), 'utf8')).join('\n');
for (const [, permission, list] of sql7.matchAll(/\('([a-z_]+\.[a-z]+)', ARRAY\[([^\]]+)\]\)/g)) {
  for (const code of list.match(/[A-Z_0-9]+/g)) (GRANTS[code] ||= []).push(permission);
}

test('đánh giá NCC: quyền theo vai trò', () => {
  for (const [code, list] of Object.entries(GRANTS)) assert.equal(validateGrant(list), null, code);
  const has = (code, key) => allowed(code).includes(key);
  assert.ok(has('BMS_OFFICER', 'POST /api/supplier-evaluations'));
  assert.ok(!has('BMS_OFFICER', 'POST /api/supplier-evaluations/:id/decision'));
  assert.ok(has('APPROVER', 'POST /api/supplier-evaluations/:id/decision'));
  assert.ok(!has('APPROVER', 'PUT /api/supplier-criteria'));
  assert.ok(has('REQUESTER', 'PUT /api/supplier-evaluations/:id/my-score'));
  assert.ok(!has('REQUESTER', 'POST /api/supplier-evaluations'));
  for (const code of [SUPER_ADMIN, ADMIN]) assert.ok(!has(code, 'PUT /api/supplier-evaluations/:id/my-score'), code);
});

test('chỉ FAD ngân sách áp dụng chính thức và mở điều chỉnh', () => {
  for (const key of ['POST /api/budget-plans/apply', 'POST /api/budget-plans/:id/reopen']) {
    assert.ok(allowed('FAD_BUDGET').includes(key), key);
    for (const code of [SUPER_ADMIN, ADMIN, 'BUDGET_OWNER', 'REQUESTER', 'EXECUTIVE']) assert.ok(!allowed(code).includes(key), code);
  }
});

test('gộp vai FAD ngân sách (029): một vai làm đủ việc, vẫn cấm tự duyệt', () => {
  const sql26 = fs.readFileSync(path.join(__dirname, '../migrations/026_role_domains.sql'), 'utf8');
  const of = (code) => sql26.match(new RegExp(`\\('${code}', ARRAY\\[([^\\]]+)\\]`))[1].match(/[a-z_]+\.[a-z_]+/g);
  const permissions = [...new Set([...of('FAD_BUDGET'), ...of('FAD_BUDGET_APPROVER')])];
  for (const p of ['budget_plan.apply', 'budget_plan.import', 'budget_adjustment.approve']) assert.ok(permissions.includes(p), p);
  assert.equal(validateGrant(permissions), null);

  for (const type of APPROVE_TYPES) assert.ok(!APPROVER_ROLES[type].includes('FAD_BUDGET_APPROVER'), type);
  const adjust = buildFlow(defaultSteps('budget_adjustment'), 1);
  assert.deepEqual(adjust.map((s) => s.role), ['FAD_BUDGET']);
  const fad = user(1, ['FAD_BUDGET'], [], [], { FAD_BUDGET: { permissions, readAll: true, writeAll: true } });
  const on = (creatorIds) => evaluate(adjust, 0, fad, { creatorIds, division: 'IT', type: 'budget_adjustment' }).code;
  assert.equal(on([2]), null);
  assert.equal(on([1]), 'SELF_APPROVAL');
});

test('chỉ ADMIN hủy được hồ sơ lỗi', () => {
  const key = 'POST /api/records/:type/:id/cancel';
  assert.ok(allowed(ADMIN).includes(key));
  for (const code of [SUPER_ADMIN, ...BUSINESS]) assert.ok(!allowed(code).includes(key), code);
  assert.ok(validateGrant(['record.cancel']), 'không cấp được cho vai trò nghiệp vụ');
});

test('danh mục NCC theo Phòng ban và điểm FAD: quyền theo vai trò', () => {
  const has = (code, key) => allowed(code).includes(key);
  assert.ok(has('REQUESTER', 'POST /api/supplier-divisions'));
  assert.ok(has('BUDGET_OWNER', 'PUT /api/supplier-divisions/:id'));
  assert.ok(!has('BMS_OFFICER', 'POST /api/supplier-divisions'));
  assert.ok(has('BMS_OFFICER', 'GET /api/supplier-divisions'));
  assert.ok(has('FAD_ACCOUNTANT', 'PUT /api/supplier-evaluations/:id/fad-score'));
  assert.ok(!has('REQUESTER', 'PUT /api/supplier-evaluations/:id/fad-score'));
  assert.ok(has(ADMIN, 'GET /api/supplier-divisions'));
  for (const code of [SUPER_ADMIN, ADMIN]) assert.ok(!has(code, 'POST /api/supplier-divisions'), code);
});

test('chỉ tài khoản quản trị sửa Khối, Phòng ban', () => {
  const route = routes.find((r) => r.method === 'PUT' && r.path === '/api/catalog/:kind/:code');
  const can = (code, kind) => allows(route, user(1, [code]), { kind });
  for (const code of [SUPER_ADMIN, ADMIN]) assert.ok(can(code, 'divisions'), code);
  for (const code of BUSINESS) assert.ok(!can(code, 'divisions'), code);
  assert.ok(can('FAD_BUDGET', 'cost-codes'));
  assert.ok(!can(SUPER_ADMIN, 'cost-codes'));
  assert.ok(validateGrant(['org.manage']), 'không cấp được cho vai trò nghiệp vụ');
});
