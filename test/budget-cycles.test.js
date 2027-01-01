const test = require('node:test');
const assert = require('node:assert/strict');
const { checkActuals, parseDeadlines } = require('../src/modules/budget/cycle-rules');
const { routes, allows } = require('./harness');

const known = { divisions: new Set(['ITD']), costCodes: new Set(['SW_1.1']) };
const row = (extra) => ({ month: 1, division: 'ITD', costCode: 'SW_1.1', amount: 100, ...extra });

test('thực chi: dòng trùng được cộng dồn, số âm được nhận', () => {
  const r = checkActuals([row(), row({ amount: -30 }), row({ month: 2, amount: 0.1 })], known);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.lines.map((l) => [l.month, l.amount]), [[1, 70], [2, 0.1]]);
  assert.equal(r.total, 70.1);
});

test('thực chi: báo lỗi theo số dòng của tệp', () => {
  const r = checkActuals([row({ row: 7, month: 13 }), row({ row: 8, division: 'XX', costCode: '', amount: NaN })], known);
  assert.deepEqual(r.errors.map((e) => e.row), [7, 8, 8, 8]);
  assert.equal(r.lines.length, 0);
});

test('hạn của kỳ: bỏ ô trống, ngày sai hoặc lùi ngày thì từ chối', () => {
  assert.deepEqual(parseDeadlines({ departmentSubmit: '2027-01-10', fadReview: '', other: 'x' }).value, { departmentSubmit: '2027-01-10' });
  assert.ok(parseDeadlines({ departmentSubmit: '2027-02-30' }).error);
  assert.ok(parseDeadlines({ departmentSubmit: '2027-02-10', groupApproval: '2027-02-01' }).error);
});

test('chỉ người có quyền quản lý kỳ mới tạo kỳ, nạp thực chi', () => {
  const route = (method, path) => routes.find((r) => r.method === method && r.path === path);
  const user = (permissions) => ({ permissions });
  for (const [method, path] of [['POST', '/api/budget-cycles'], ['PUT', '/api/budget-cycles/:id'], ['POST', '/api/budget-actuals/import'], ['GET', '/api/budget-actuals']]) {
    assert.ok(allows(route(method, path), user(['budget_cycle.manage'])), path);
    assert.ok(!allows(route(method, path), user(['budget_plan.view', 'budget_plan.edit'])), path);
  }
  assert.ok(allows(route('GET', '/api/budget-cycles'), user(['budget_plan.view'])));
});

test('vai trò tổng hợp, phát hành đặt ở luồng: chặn người không giữ vai trò', () => {
  const { roleGateError } = require('../src/modules/budget/cycle-rules');
  const options = { ITD: { publishRole: 'FAD_BUDGET', draftRole: null }, HR: { publishRole: null } };
  assert.equal(roleGateError(options, ['FAD_BUDGET'], 'publishRole'), null);
  assert.match(roleGateError(options, ['BMS_MANAGER'], 'publishRole').message, /ITD/);
  assert.equal(roleGateError(options, [], 'draftRole'), null);
});

test('bước chỉ định người: chỉ người đó hoặc người được họ ủy quyền', () => {
  const { personError, roleGateError } = require('../src/modules/budget/cycle-rules');
  assert.equal(personError(null, [1], 'x'), null);
  assert.equal(personError(2, [1, 2], 'x'), null);
  assert.equal(personError(2, [1], 'x').code, 'FORBIDDEN_PERSON');
  const options = { ITD: { publishUserId: 7 }, HR: {} };
  assert.equal(roleGateError(options, [], 'publishRole', [7]), null);
  assert.match(roleGateError(options, [], 'publishRole', [8]).message, /ITD/);
});

test('thư phát hành: dùng mẫu đã sửa, bỏ trống thì dùng mẫu hệ thống', () => {
  const { releaseText } = require('../src/modules/budget/cycle-rules');
  const values = { year: 2027, division: 'ITD', due: '2026-10-31' };
  assert.equal(releaseText({}, 'mailSubject', values), 'Phát hành ngân sách năm 2027: ITD');
  assert.equal(releaseText({ mailBody: '{phong_ban} nộp trước {han_nop}, so với {nam_truoc} {sai}' }, 'mailBody', values), 'ITD nộp trước 31/10/2026, so với 2026 {sai}');
  assert.match(releaseText(null, 'noticeBody', { year: 2027 }), /hạn nộp chưa đặt/);
});

test('xóa kỳ: kỳ đã mở vẫn xóa được khi chưa Phòng ban nào nhận phiếu', () => {
  const { deleteError } = require('../src/modules/budget/cycle-rules');
  assert.equal(deleteError('DRAFT', 0), null);
  assert.equal(deleteError('OPEN', 0), null);
  assert.equal(deleteError('OPEN', 1).code, 'BAD_STATE');
  assert.equal(deleteError('CLOSED', 0).code, 'BAD_STATE');
});
