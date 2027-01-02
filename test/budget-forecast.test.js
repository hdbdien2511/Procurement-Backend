const test = require('node:test');
const assert = require('node:assert');
const { compute, needsNote, notReady, spread } = require('../src/modules/budget/forecast-rules');
const { compare, missingNotes, removedRows } = require('../src/modules/budget/scope');

const months = (list) => [...list, ...Array(12 - list.length).fill(0)];
const line = (over) => ({ costCode: 'HWM_1', actuals: months(Array(9).fill(100)), ...over });

test('ước cả năm = thực chi đến nay + bình quân 3 tháng gần nhất cho các tháng còn lại', () => {
  const r = compute(line({ actuals: months([50, 50, 50, 50, 50, 50, 90, 100, 110]) }), 9, {});
  assert.deepEqual([r.toDate, r.runRate, r.estimate, r.amount], [600, 100, 900, 945]);
});

test('đủ 12 tháng thì ước bằng thực chi, mặc định tăng giá 5%, không phải giải trình', () => {
  const r = compute(line({ actuals: Array(12).fill(100) }), 12, {});
  assert.deepEqual([r.estimate, r.amount], [1200, 1260]);
  assert.equal(needsNote(r.amount, r.estimate, 5), false);
  assert.equal(needsNote(1261 + 1, r.estimate, 5), true);
});

test('tỷ lệ tăng lấy theo dòng, rồi nhóm mã, rồi kỳ', () => {
  const settings = { ratePct: 5, groupRates: { HWM: 8 } };
  assert.equal(compute(line(), 9, settings).ratePct, 8);
  assert.equal(compute(line({ ratePct: 2 }), 9, settings).ratePct, 2);
  assert.equal(compute(line({ costCode: 'SWM_1' }), 9, settings).ratePct, 5);
});

test('tỷ lệ của Main Item được ưu tiên hơn đầu mã', () => {
  const settings = { ratePct: 5, groupRates: { 'Phần cứng': 10, HWM: 8 } };
  assert.equal(compute(line({ mainItem: 'Phần cứng' }), 9, settings).ratePct, 10);
});

test('nghi trả một lần thì không ước thêm, vẫn cộng tăng giá, có cảnh báo', () => {
  const r = compute(line({ actuals: months([0, 500, 0, 0, 0, 0, 0, 0, 0]) }), 9, {});
  assert.deepEqual([r.method, r.estimate, r.amount, r.warnings], ['NONE', 500, 525, ['ONE_OFF']]);
});

test('ít tháng số liệu hoặc chênh lớn thì cảnh báo', () => {
  assert.deepEqual(compute(line({ actuals: months([100, 100]) }), 2, {}).warnings, ['FEW_MONTHS']);
  assert.deepEqual(compute(line({ actuals: months([100, 100, 100, 100, 100, 100, 10, 100, 300]) }), 9, {}).warnings, ['VOLATILE']);
});

test('chỉ tăng quá ngưỡng hoặc khoản mới mới phải giải trình', () => {
  assert.equal(needsNote(50, 100, 5), false);
  assert.equal(needsNote(106, 100, 5), true);
  assert.equal(needsNote(10, 0, 5), true);
});

test('chưa có forecast hoặc thiếu giải trình thì không phát hành được', () => {
  assert.match(notReady('ITD', [], 5), /chưa có forecast/);
  assert.match(notReady('ITD', [{ costCode: 'A', amount: 120, estimate: 100 }], 5), /thiếu giải trình A/);
  assert.equal(notReady('ITD', [{ costCode: 'A', amount: 120, estimate: 100, note: 'thêm người dùng' }], 5), null);
});

test('chia 12 tháng giữ đúng tổng', () => {
  assert.equal(spread(1000).reduce((a, b) => a + b, 0), 1000);
});

test('phiếu lập từ forecast: Phòng ban đổi số hoặc thêm mã thì phải nêu lý do riêng', () => {
  const forecast = new Map([['A', { amount: 100, notes: ['FAD: tăng giá'] }], ['B', { amount: 100, notes: [] }]]);
  const lines = [
    { costCode: 'A', amount: 90, justification: 'FAD: tăng giá' },
    { costCode: 'B', amount: 100 },
    { costCode: 'C', amount: 5, justification: 'dự án mới' },
  ];
  const rows = compare(lines, new Map(), 5, forecast);
  assert.deepEqual(rows.map((r) => r.needsNote), [true, false, true]);
  assert.deepEqual(missingNotes(lines, rows), [1]);
});

test('bỏ hẳn mã trong forecast thì phải ghi lý do, chỉ tính trong phạm vi được giao', () => {
  const forecast = new Map([['A', { amount: 100 }], ['B', { amount: 50 }], ['C', { amount: 5 }]]);
  const rows = removedRows([{ costCode: 'A' }], forecast, { C: 'hết hợp đồng' });
  assert.deepEqual(rows.map((r) => [r.costCode, r.note]), [['B', ''], ['C', 'hết hợp đồng']]);
  assert.deepEqual(removedRows([], forecast, {}, new Map(), (l) => l.costCode === 'B').map((r) => r.costCode), ['B']);
});

test('bảng lập ngân sách: Payment, ngân sách năm trước và định hướng', () => {
  const { sheetOf } = require('../src/modules/budget/forecast-rules');
  const l = line({ estimate: 1200, amount: 1260, sheet: { outlook: [null, 2000, null] } });
  const s = sheetOf(l, { lastMonth: 9, settings: {}, payments: months(Array(9).fill(50)), reference: { original: 1000, adjustment: 500, priorActual: 800 } });
  assert.deepEqual(s.payment, { toDate: 450, forecast: 150, total: 600 });
  assert.deepEqual(s.expense, { toDate: 900, forecast: 300, total: 1200 });
  assert.deepEqual(s.budget, { original: 1000, adjustment: 500, total: 1500, usedPct: 80 });
  assert.deepEqual(s.outlook, [1323, 2000, 2100]);
});

test('ô bắt buộc còn trống thì chưa trình được, đủ 12 tháng thì không cần cơ sở ước tính', () => {
  const { DEFAULTS } = require('../src/modules/budget/forecast-rules');
  const l = line({ amount: 100, estimate: 100, note: '', sheet: { khoiAmount: 0, khoiFactors: 'x' } });
  assert.match(notReady('ITD', [l], 5, DEFAULTS.required, 9), /cơ sở ước tính, yếu tố cấu thành chi phí/);
  assert.equal(notReady('ITD', [{ ...l, note: 'y' }], 5, DEFAULTS.required, 12), null);
});
