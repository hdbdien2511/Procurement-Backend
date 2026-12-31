const test = require('node:test');
const assert = require('node:assert');
const { finalPairs, outcomeOf, suggest, totals } = require('../src/modules/review/value');

const rule = (code, checkType, keywords = '', threshold = null) => ({ code, title: code, level: 'WARN', active: true, checkType, keywords, threshold, docTypes: [] });
const file = (id, round, name, kind = 'REQUESTER') => ({ id, round, name, kind, related: false });

test('ghép bản nộp đầu với bản ký hoặc bản sửa cuối', () => {
  const ids = (files) => finalPairs(files).map((p) => [p.base.id, p.target?.id ?? null]);
  assert.deepStrictEqual(ids([file(1, 1, 'hd.docx')]), [[1, null]]);
  assert.deepStrictEqual(ids([file(1, 1, 'hd.docx'), file(2, 2, 'hd-v2.docx'), file(3, 3, 'hd-v3.docx')]), [[1, 3]]);
  assert.deepStrictEqual(ids([file(1, 1, 'hd.docx'), file(2, 2, 'hd.docx'), file(3, 2, 'hd-ky.docx', 'SIGNED')]), [[1, 3]]);
  assert.deepStrictEqual(ids([file(1, 1, 'a.docx'), file(2, 1, 'b.docx'), file(3, 2, 'b.docx')]), [[1, null], [2, 3]]);
  assert.deepStrictEqual(ids([file(1, 1, 'hd.pdf')]), []);
});

test('đếm thay đổi và rủi ro đã xử lý, còn lại', () => {
  const rules = [rule('A1', 'MAX_PERCENT', 'tạm ứng', 50), rule('C6', 'REQUIRE', 'bảo mật'), rule('B4', 'FORBID', 'tự động gia hạn')];
  const out = outcomeOf(['Tạm ứng 70% giá trị', 'Hợp đồng tự động gia hạn'], ['Tạm ứng 30% giá trị', 'Hợp đồng tự động gia hạn', 'Các bên có nghĩa vụ bảo mật'], rules, 'HOP_DONG', null);
  assert.strictEqual(out.total, 2);
  assert.strictEqual(out.percent, 1);
  assert.strictEqual(out.money, 0);
  assert.deepStrictEqual(out.resolved.map((r) => r.code), ['A1', 'C6']);
  assert.deepStrictEqual(out.remaining.map((r) => r.code), ['B4']);
});

test('đề xuất cụm lặp lại ở nhiều hợp đồng, bỏ cụm đã có quy tắc và đề xuất đã bỏ qua', () => {
  const change = (before, after) => ({ changes: [[before, after]], resolved: [], remaining: [{ code: 'C6', title: 'bảo mật' }] });
  const one = change('Bên B được quyền thu thêm phụ phí quản lý', '');
  const outcomes = [{ caseId: 1, data: one }, { caseId: 2, data: one }, { caseId: 3, data: change('Giữ nguyên', 'Giữ nguyên') }];
  const found = suggest(outcomes, [rule('C6', 'REQUIRE', 'bảo mật')]);
  assert.deepStrictEqual(found.map((s) => [s.type, s.cases]), [['FORBID', 2], ['NOISY', 3]]);
  assert.ok(found[0].phrase.includes('phụ phí'));
  assert.deepStrictEqual(suggest(outcomes, [rule('X', 'FORBID', 'phụ phí quản lý'), rule('C6', 'REQUIRE', 'bảo mật')]).map((s) => s.type), ['NOISY']);
  assert.deepStrictEqual(suggest(outcomes, [], found.map((s) => s.key)), []);
  // Một hợp đồng thì chưa đủ để đề xuất.
  assert.deepStrictEqual(suggest([outcomes[0]], []), []);
});

test('tổng hợp giá trị theo tiền tệ, chỉ khi có cả số đề nghị và số ký', () => {
  const row = (amount, signedAmount, data) => ({ amount, signedAmount, currency: 'VND', data });
  const sum = totals([row(100, 90, { total: 3, resolved: [1], remaining: [] }), row(50, null, { total: null })]);
  assert.deepStrictEqual(sum.amounts, [{ currency: 'VND', contracts: 1, proposed: 100, signed: 90 }]);
  assert.deepStrictEqual([sum.contracts, sum.changed, sum.notCompared, sum.changes, sum.resolved], [2, 1, 1, 3, 1]);
});
