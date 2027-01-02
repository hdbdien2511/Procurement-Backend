const test = require('node:test');
const assert = require('node:assert');

const { fieldKey, planChanges, prepareChanges, visibleRows } = require('../src/modules/budget/change-rules');
const { currentStep, daysLeft, flowStepNo } = require('../src/modules/budget/progress-rules');

const change = (extra) => ({ costCode: 'SW_1', oldValue: 100, newValue: 120, ...extra });
const missing = (changes, options) => prepareChanges(changes, { userId: 2, ...options }).missing;
const line = (amount, extra) => ({ costCode: 'SW_1', expenseType: 'BAU', amount, originalAmount: amount, currency: 'VND', ...extra });

test('sửa số người khác nhập phải có lý do', () => {
  assert.strictEqual(missing([change({ enteredBy: 1 })]).length, 1);
  assert.strictEqual(missing([change({ enteredBy: 1, reason: '  ' })]).length, 1);
  assert.strictEqual(missing([change({ enteredBy: 1, reason: 'cắt theo hạn mức' })]).length, 0);
  assert.strictEqual(missing([change({ enteredBy: 1 })], { reason: 'lý do chung' }).length, 0);
  assert.strictEqual(missing([change({ enteredBy: 1, newValue: null })]).length, 1);
});

test('số mình nhập, ô còn trống, chữ diễn giải không đòi lý do', () => {
  assert.strictEqual(missing([change({ enteredBy: 2 })]).length, 0);
  assert.strictEqual(missing([change({ enteredBy: 1, oldValue: null })]).length, 0);
  assert.strictEqual(missing([change({ enteredBy: 1, field: 'justification', oldValue: 'a', newValue: 'b' })]).length, 0);
});

test('người sửa gần nhất trong lịch sử là người nhập số hiện tại', () => {
  const last = new Map([[fieldKey({ costCode: 'SW_1' }), { actorId: 2, value: 100 }]]);
  assert.strictEqual(missing([change({ enteredBy: 1 })], { last }).length, 0);
  // Số đã bị đổi ngoài lịch sử thì tin người nhập do nơi gọi đưa.
  last.get(fieldKey({ costCode: 'SW_1' })).value = 90;
  assert.strictEqual(missing([change({ enteredBy: 1 })], { last }).length, 1);
});

test('số không đổi thì không ghi, đổi tỷ giá hay Cost Center không phải sửa số', () => {
  assert.strictEqual(prepareChanges([change({ newValue: 100.001 })], { userId: 2 }).rows.length, 0);
  const usd = (vnd) => line(vnd, { currency: 'USD', originalAmount: 10, costCenter: 'A' });
  assert.deepStrictEqual(planChanges([usd(250000)], [{ ...usd(260000), costCenter: 'B' }]), []);
});

test('thay đổi của phiếu gộp theo mã, BAU/NEW, dự án', () => {
  const rows = planChanges([line(100), line(50), line(7, { costCode: 'HW_1' })], [line(180)], { removedNotes: { HW_1: 'không mua' }, enteredBy: () => 1 });
  assert.deepStrictEqual(rows.map((r) => [r.costCode, r.oldValue, r.newValue, r.reason]), [['SW_1', 150, 180, null], ['HW_1', 7, null, 'không mua']]);
  assert.strictEqual(missing(rows).map((r) => r.costCode).join(), 'SW_1');
});

const row = (id, at, oldValue, newValue, extra) => ({
  id, costCode: 'SW_1', expenseType: 'BAU', item: '', field: 'amount', oldValue, newValue, createdAt: at, step: 4, internal: true, reason: null, ...extra,
});

test('FAD chỉ thấy số từ bản GĐNV đã gửi, Phòng ban không thấy bản nháp của FAD', () => {
  const rows = [row(1, '2027-01-01', null, 100, { step: 1, internal: false }), row(2, '2027-01-02', 100, 120), row(3, '2027-01-03', 120, 130), row(4, '2027-01-06', 130, 90)];
  const fad = visibleRows(rows, { fad: true, sends: [{ at: '2027-01-04', actorName: 'GĐ' }] });
  assert.deepStrictEqual(fad.entries.map((e) => [e.oldValue, e.newValue, e.actorName || null]), [[null, 100, null], [100, 130, 'GĐ']]);
  assert.strictEqual([...fad.unsent.values()][0], 130);
  assert.deepStrictEqual(visibleRows(rows, { fad: false }).entries.map((e) => e.id), [2, 3, 4]);
});

test('bước hiện tại suy ra từ trạng thái phiếu, giao việc, luồng, gói trình', () => {
  const flow = [{ role: 'BUDGET_OWNER' }, { role: 'FAD_BUDGET' }, { role: 'BUDGET_OWNER' }, { role: 'GROUP_DIRECTOR' }];
  assert.deepStrictEqual(flow.map((_s, i) => flowStepNo(flow, i)), [5, 6, 7, 8]);
  const at = (plan, extra) => currentStep({ plan, ...extra });
  assert.strictEqual(at(null), 1);
  assert.strictEqual(at({ fadDraft: true }, { pendingPublish: true }), 2);
  assert.strictEqual(at({ status: 'DRAFT' }), 3);
  assert.strictEqual(at({ status: 'DRAFT' }, { assignments: [{ submittedAt: null }] }), 4);
  assert.strictEqual(at({ status: 'DRAFT' }, { assignments: [{ submittedAt: '2027-01-01' }] }), 5);
  assert.strictEqual(at({ status: 'PENDING', flow, stepIndex: 1 }), 6);
  assert.strictEqual(at({ status: 'APPROVED' }), 9);
  assert.strictEqual(at({ status: 'APPROVED' }, { pack: { status: 'PENDING' } }), 10);
  assert.strictEqual(at({ status: 'APPROVED' }, { pack: { status: 'APPROVED' } }), 11);
  assert.strictEqual(at({ status: 'ACTIVE' }), 12);
  assert.strictEqual(daysLeft('2027-01-05', '2027-01-02'), 3);
  assert.strictEqual(daysLeft(null, '2027-01-02'), null);
});

test('bảng lịch sử chỉ ghi thêm và module ngân sách xuất recordChanges', () => {
  const sql = require('fs').readFileSync(require('path').join(__dirname, '../migrations/070_budget_number_changes.sql'), 'utf8');
  assert.match(sql, /BEFORE UPDATE OR DELETE ON budget_number_changes/);
  assert.match(sql, /BEFORE TRUNCATE ON budget_number_changes/);
});

test('route lịch sử và tiến độ cần quyền xem ngân sách, đứng trước /:id', () => {
  const { routes, isProtected, allows } = require('./harness');
  const paths = routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/budget-plans')).map((r) => r.path);
  for (const name of ['history', 'progress']) {
    const path = `/api/budget-plans/${name}`;
    assert.ok(paths.indexOf(path) >= 0 && paths.indexOf(path) < paths.indexOf('/api/budget-plans/:id'), path);
    const route = routes.find((r) => r.method === 'GET' && r.path === path);
    assert.ok(isProtected(route));
    assert.ok(!allows(route, { id: 1, roles: [], permissions: [], divisions: [] }));
  }
  assert.strictEqual(typeof require('../src/modules/budget/index').recordChanges, 'function');
});

test('recordChanges: thiếu lý do thì không ghi gì, đủ lý do thì ghi kèm người, vai trò, bước', async () => {
  require('./harness');
  const { recordChanges } = require('../src/modules/budget/index');
  const inserts = [];
  const c = { query: async (sql, params) => { if (sql.includes('INSERT INTO budget_number_changes')) inserts.push(params); return { rows: [], rowCount: 0 }; } };
  const input = { year: 2027, division: 'IT', step: 5, user: { id: 2, roles: ['BUDGET_OWNER'] } };
  await assert.rejects(recordChanges(c, { ...input, changes: [change({ enteredBy: 1 })] }),
    (e) => e.status === 400 && e.code === 'CHANGE_REASON_REQUIRED' && e.details[0].costCode === 'SW_1');
  assert.strictEqual(inserts.length, 0);
  assert.strictEqual(await recordChanges(c, { ...input, changes: [change({ enteredBy: 1 })], reason: 'hạn mức' }), 1);
  assert.deepStrictEqual(inserts[0].slice(7), [2, 'BUDGET_OWNER', 5, 1, '100', '120', 'hạn mức']);
});
