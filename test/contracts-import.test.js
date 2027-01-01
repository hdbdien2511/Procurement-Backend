const test = require('node:test');
const assert = require('node:assert/strict');
const { COLUMNS, STEP_COLUMNS, parseImport, toDate, toMoney } = require('../src/modules/contracts/import-rules');
const { dueItems } = require('../src/modules/contracts/reminder-rules');

const HEADER = [...COLUMNS, ...STEP_COLUMNS].map(([, h]) => h);
const row = (values) => HEADER.map((h) => values[h] ?? '');
const base = { 'Số hợp đồng': 'HD-01', 'Tên hợp đồng': 'Bảo trì', 'Nhà cung cấp': 'Cty A', 'Giá trị': '1.000.000' };
const context = { divisions: [{ code: 'IT', name: 'Công nghệ' }], existing: [{ id: 7, number: 'HD-CU', parentId: null }] };
const run = (...rows) => parseImport([HEADER, ...rows.map(row)], context);

test('đọc ngày và số tiền theo nhiều cách viết', () => {
  assert.equal(toDate(45658), '2025-01-01');
  assert.equal(toDate('5/3/2026'), '2026-03-05');
  assert.equal(toDate('31/02/2026'), undefined);
  assert.equal(toMoney('1.250.000,5'), 1250000.5);
  assert.equal(toMoney('1,250,000'), 1250000);
  assert.equal(toMoney('một triệu'), undefined);
});

test('gộp các dòng cùng số hợp đồng thành nhiều đợt thanh toán', () => {
  const { results, ready } = run(
    { ...base, 'Khối, Phòng ban': 'công nghệ', 'Loại đợt': 'Tạm ứng', 'Nội dung đợt': 'Đợt 1', 'Đến hạn': '01/02/2026', 'Số tiền đợt': 300000 },
    { 'Số hợp đồng': 'hd-01', 'Nội dung đợt': 'Đợt 2', 'Đến hạn': '01/03/2026', 'Số tiền đợt': 700000 },
  );
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'new');
  assert.equal(ready[0].data.division, 'IT');
  assert.equal(ready[0].data.amount, 1000000);
  assert.deepEqual(ready[0].data.milestones.map((m) => m.kind), ['TAM_UNG', 'THANH_TOAN']);
});

test('số đã có thì bỏ qua, dòng sai thì báo lỗi, phụ lục xếp sau hợp đồng gốc', () => {
  const { results, ready } = run(
    { ...base, 'Số hợp đồng': 'PL-01', 'Số hợp đồng gốc': 'HD-01' },
    base,
    { ...base, 'Số hợp đồng': 'hd-cu' },
    { ...base, 'Số hợp đồng': 'HD-02', 'Giá trị': 'abc' },
    { ...base, 'Số hợp đồng': 'PL-02', 'Số hợp đồng gốc': 'HD-02' },
    { ...base, 'Số hợp đồng': 'PL-03', 'Số hợp đồng gốc': 'HD-CU' },
  );
  assert.deepEqual(results.map((r) => r.status), ['new', 'new', 'duplicate', 'error', 'error', 'new']);
  assert.deepEqual(ready.map((r) => r.data.number), ['HD-01', 'PL-01', 'PL-03']);
  assert.equal(ready[2].parentId, 7);
});

test('thiếu cột bắt buộc thì từ chối cả tệp', () => {
  assert.throws(() => parseImport([['Số hợp đồng'], ['A']], context), /Thiếu cột/);
});

test('mốc nhắc đổi khóa khi tới gần hạn, hợp đồng đã đóng không nhắc', () => {
  const record = { id: 1, number: 'HD-01', supplierName: 'Cty A', state: 'ACTIVE', endDate: '2026-04-01', autoRenew: false, noticeDays: 0 };
  const keys = (today, extra = {}, steps = []) => dueItems([{ ...record, ...extra }], steps, today).map((i) => i.key);
  assert.deepEqual(keys('2025-12-01'), []);
  assert.deepEqual(keys('2026-01-15'), ['1:end:2026-04-01:early']);
  assert.deepEqual(keys('2026-03-10'), ['1:end:2026-04-01:month']);
  assert.deepEqual(keys('2026-03-30'), ['1:end:2026-04-01:urgent']);
  assert.deepEqual(keys('2026-04-02'), ['1:end:2026-04-01:late']);
  assert.deepEqual(keys('2026-04-02', { state: 'CLOSED' }), []);
  const steps = [{ recordId: 1, title: 'Đợt 1', dueDate: '2026-01-05', paidOn: null }, { recordId: 1, title: 'Đợt 2', dueDate: '2026-01-01', paidOn: '2026-01-01' }];
  assert.deepEqual(keys('2026-01-01', { endDate: null }, steps), ['1:pay:Đợt 1:2026-01-05:urgent']);
});

test('trường thống kê: đọc danh sách mã, gắn phụ lục với hợp đồng gốc, trạng thái rà soát', () => {
  const { parseImport: parse } = require('../src/modules/contracts/import-rules');
  const { buildReport } = require('../src/modules/contracts/report');
  const rows = [
    ['Số hợp đồng', 'Tên hợp đồng', 'Nhà cung cấp', 'Giá trị', 'Loại đối tác', 'Hình thức', 'Mã L8', 'Đã rà soát ngoài hệ thống', 'Số hợp đồng gốc'],
    ['HD-9', 'Gốc', 'A', 100, 'Tổ chức', 'Mua đứt bán đoạn', 'SW_1.1; HW_2', 'Có', ''],
    ['PL-1', 'Phụ lục', 'A', 10, 'Cá nhân', '', '', '', 'HD-9'],
  ];
  const { ready } = parse(rows, { divisions: [], existing: [] });
  assert.deepEqual([ready[0].data.partyType, ready[0].data.form, ready[0].data.l8Codes], ['ORG', 'TRON_GOI', ['SW_1.1', 'HW_2']]);
  const records = ready.map((r, i) => ({ ...r.data, id: i + 1, caseId: null, parentId: i ? 1 : null }));
  const out = buildReport({ records, milestones: [], cases: [], today: '2027-01-01', costCodes: ['SW_1.1'] }).contracts;
  assert.deepEqual(out.map((c) => [c.contractNumber, c.appendixNumber, c.reviewed]), [['HD-9', '', 'OUTSIDE'], ['HD-9', 'PL-1', 'NONE']]);
  assert.ok(out[0].flags.some((f) => f.code === 'L8_UNKNOWN'));
});
