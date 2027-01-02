const test = require('node:test');
const assert = require('node:assert');
const r = require('../src/modules/budget/forecast-sheet-rules');
const { settingsOf } = require('../src/modules/budget/forecast-rules');

test('cột Khối không còn bắt buộc, kể cả khi kỳ cũ đã lưu', () => {
  assert.deepStrictEqual(settingsOf({}).required, ['basis', 'factors']);
  assert.deepStrictEqual(settingsOf({ required: ['factors', 'khoiAmount', 'khoiFactors'] }).required, ['factors']);
});

test('client không ghi đè được cột Khối, bình luận, cờ cần sửa', () => {
  const before = { khoiAmount: 5, threads: { fad: [{ id: 'a' }] }, fix: { done: false } };
  const next = r.mergeSheet(before, { basis: 'x', khoiAmount: 999, fix: { done: true }, submitted: { amount: 1 } });
  assert.deepStrictEqual(next, { basis: 'x', ...before });
});

test('đã tách dòng chi tiết thì số của mã bằng tổng các dòng', () => {
  const sheet = r.mergeSheet(null, { items: [{ name: 'a', quantity: 3, price: 100 }, { name: 'b', amount: 50 }] });
  assert.strictEqual(r.overrideOf(sheet, 999), 350);
  assert.strictEqual(r.overrideOf(r.mergeSheet(null, { items: [] }), 999), 999);
});

test('chỉ xóa được bình luận của mình', () => {
  const sheet = r.addComment({}, 'fad', { id: 'a', byId: 1, text: 'x' });
  assert.strictEqual(r.removeComment(sheet, 'fad', 'a', 2), null);
  assert.deepStrictEqual(r.removeComment(sheet, 'fad', 'a', 1).threads.fad, []);
});

test('chỉ báo ô đã đổi từ lần trình thứ hai', () => {
  const first = r.markSubmitted({}, { amount: 100, note: 'a' });
  assert.deepStrictEqual(r.changedSince(first, { amount: 100, note: 'a' }), []);
  const second = r.markSubmitted(first, { amount: 120, note: 'a' });
  assert.deepStrictEqual(r.changedSince(second, { amount: 120, note: 'a' }), ['amount']);
});

test('số sửa sau lần trình đầu được đánh dấu kèm số cũ', () => {
  const first = r.markSubmitted({}, { amount: 100, note: 'a' });
  assert.deepStrictEqual(r.wasOf(first, { amount: 90, note: 'a' }), { amount: 100 });
});

test('dòng cần sửa chưa đánh dấu thì còn phải làm', () => {
  const line = (done, excluded) => ({ costCode: 'A', excluded, sheet: { fix: { done } } });
  assert.deepStrictEqual(r.unfixed([line(false), line(true), line(false, true)]), ['A']);
});
