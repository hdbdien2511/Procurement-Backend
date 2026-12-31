// Hạn xử lý và ngày nghỉ chỉnh trên app: mặc định, cấu hình đã lưu, hạn của bước, quyền của route.
process.env.REVIEW_HOLIDAYS = '2027-04-30';
const { allows, routes } = require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const repo = require('../src/modules/review/repo');
const settings = require('../src/modules/review/settings');

const vn = (s) => new Date(`${s}+07:00`);

// Kết nối giả: trả dòng cấu hình, ghi lại câu lệnh đã chạy.
const db = (row) => {
  const calls = [];
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rows: row && sql.includes('review_settings') ? [row] : [] }; } };
};
const saved = { toTrinh: 1, hopDong: 10, phuLuc: 2, remindAfterDays: 4, holidays: ['2027-01-04'] };

test('chưa lưu cấu hình: 3, 5, 3 ngày làm việc, nhắc sau 3 ngày', async () => {
  await settings.refresh(db(null));
  assert.deepEqual(['TO_TRINH', 'HOP_DONG', 'PHU_LUC'].map(settings.slaHours), [24, 40, 24]);
  assert.equal(settings.current().remindAfterDays, 3);
  assert.deepEqual([...settings.holidays()], ['2027-04-30']);
});

test('phiếu mới dùng hạn và ngày nghỉ đã lưu; hạn của bước vẫn được ưu tiên', async () => {
  const c = db(saved);
  const now = vn('2026-12-31T16:00:00');
  await repo.insertPart(c, 1, 'FINANCE', 'TO_TRINH', now);
  // 1 giờ còn lại hôm nay; 01/01 (thứ Sáu) làm việc, 02-03/01 cuối tuần, 04/01 nghỉ theo cấu hình.
  const insert = c.calls.at(-1).params;
  assert.equal(insert[5], 8);
  assert.deepEqual(insert[3], vn('2027-01-01T16:00:00'));
  assert.deepEqual(repo.dueFor('TO_TRINH', vn('2027-01-01T16:00:00'), 8), vn('2027-01-05T16:00:00'));
  await repo.insertPart(c, 1, 'LEGAL', 'HOP_DONG', now, { slaDays: 2 });
  assert.equal(c.calls.at(-1).params[5], 16);
  await repo.insertPart(c, 1, 'LEGAL', 'HOP_DONG', now, { role: 'LEGAL_REVIEWER' });
  assert.equal(c.calls.at(-1).params[5], 80);
  assert.ok(settings.holidays().has('2027-04-30') && settings.holidays().has('2027-01-04'));
});

test('ngày nghỉ: bỏ ngày sai, bỏ trùng, xếp theo thứ tự', () => {
  assert.deepEqual(settings.cleanDates(['2027-09-02', '2027-02-30', 'sai', '2027-01-01', '2027-09-02']), ['2027-01-01', '2027-09-02']);
});

test('chỉ điều phối sửa được cấu hình, kiểm toán chỉ xem', () => {
  const route = (method) => routes.find((r) => r.method === method && r.path === '/api/review/settings');
  const user = (...permissions) => ({ roles: [], permissions });
  assert.ok(allows(route('PUT'), user('review.coordinate')));
  assert.ok(!allows(route('PUT'), user('review.audit')));
  assert.ok(allows(route('GET'), user('review.audit')));
  assert.ok(!allows(route('GET'), user('review.submit')));
});

test('nhắc sắp quá hạn khi phiếu đã chờ đủ số ngày làm việc, chỉ một lần', async (t) => {
  const { pool } = require('../src/shared/db');
  const notify = require('../src/modules/review/notify');
  const { runJobs } = require('../src/modules/review/jobs');
  // Hạn còn xa (30 ngày) nên chỉ quy tắc "đã chờ N ngày" mới kích hoạt được.
  const part = { id: 7, part: 'FINANCE', status: 'DANG_XEM', startedAt: vn('2027-03-01T09:00:00'), dueAt: vn('2027-04-15T09:00:00'), warnedAt: null, overdueAt: null };
  const query = async (sql, params) => {
    if (sql.startsWith('UPDATE review_parts SET warned_at')) part.warnedAt = params[1];
    if (sql.includes('FROM review_settings')) return { rows: [{ ...saved, remindAfterDays: 3, holidays: [] }] };
    return { rows: sql.includes('JOIN review_cases') ? [{ case_id: 1 }] : [] };
  };
  const sent = [];
  t.mock.method(pool, 'query', query);
  pool.connect = async () => ({ query, release() {} });
  t.after(() => { delete pool.connect; });
  t.mock.method(repo, 'lockCase', async () => ({ id: 1, code: 'REV-2027-0001', status: 'DANG_REVIEW' }));
  t.mock.method(repo, 'partsOf', async () => [part]);
  t.mock.method(notify, 'toReviewers', async (_c, _k, _p, subject) => sent.push(subject));
  t.mock.method(notify, 'coordinators', async () => []);
  t.mock.method(console, 'error', () => {});

  await runJobs(vn('2027-03-03T17:00:00'));
  assert.deepEqual(sent, []);
  await runJobs(vn('2027-03-04T09:00:00'));
  await runJobs(vn('2027-03-05T09:00:00'));
  assert.deepEqual(sent, ['Phiếu rà soát sắp quá hạn']);
});
