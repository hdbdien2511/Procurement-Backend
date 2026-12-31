const test = require('node:test');
const assert = require('node:assert');
const { group3, pickVersions, topicOf } = require('../src/modules/review/compare3');

const base = [
  'Điều 1. Giá trị hợp đồng',
  'Giá trị hợp đồng là 100.000.000 đồng đã gồm thuế.',
  'Bên A thanh toán trong 30 ngày kể từ ngày nhận hóa đơn.',
  'Điều 2. Phạt vi phạm',
  'Mức phạt chậm giao hàng là 8% giá trị phần vi phạm.',
  'Hai bên giữ bí mật thông tin của nhau.',
];
const edit = (lines, index, text) => lines.map((l, i) => (i === index ? text : l));
const of = (items) => items.map((i) => [i.kind, i.op, i.base]);

test('chỉ một bên sửa thì là điều chỉnh độc lập', () => {
  const finance = edit(base, 1, 'Giá trị hợp đồng là 120.000.000 đồng đã gồm thuế.');
  const legal = edit(base, 5, 'Hai bên giữ bí mật thông tin của nhau trong 3 năm.');
  const items = group3(base, finance, legal);
  assert.deepStrictEqual(of(items), [['FINANCE', 'edit', base[1]], ['LEGAL', 'edit', base[5]]]);
  assert.strictEqual(items[0].money, true);
  assert.strictEqual(items[0].legal, null);
  assert.strictEqual(items[0].clause, base[0]);
  assert.strictEqual(items[0].topic, 'Giá trị và thanh toán');
  assert.ok(items[0].financeParts.some((p) => p.type === 'ins'));
});

test('sửa giống nhau là thống nhất, sửa khác nhau là xung đột', () => {
  const same = 'Bên A thanh toán trong 45 ngày kể từ ngày nhận hóa đơn.';
  const finance = edit(edit(base, 2, same), 4, 'Mức phạt chậm giao hàng là 5% giá trị phần vi phạm.');
  const legal = edit(edit(base, 2, same), 4, 'Mức phạt chậm giao hàng là 12% giá trị phần vi phạm.');
  const items = group3(base, finance, legal);
  assert.deepStrictEqual(of(items), [['AGREED', 'edit', base[2]], ['CONFLICT', 'edit', base[4]]]);
  assert.strictEqual(items[1].topic, 'Phạt vi phạm');
});

test('một bên xóa, bên kia sửa cùng đoạn là xung đột', () => {
  const finance = base.filter((_, i) => i !== 5);
  const legal = edit(base, 5, 'Hai bên giữ bí mật thông tin của nhau trong 3 năm.');
  const items = group3(base, finance, legal);
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].kind, 'CONFLICT');
  assert.strictEqual(items[0].finance, '');
});

test('đoạn thêm mới và đoạn xóa', () => {
  const added = 'Bên B nộp bảo lãnh tạm ứng trước khi nhận tiền.';
  const other = 'Tranh chấp được giải quyết tại Tòa án có thẩm quyền.';
  const items = group3(base, [...base.slice(0, 3), added, ...base.slice(3)], [...base, other]);
  assert.deepStrictEqual(items.map((i) => [i.kind, i.op, i.finance, i.legal]), [['FINANCE', 'ins', added, null], ['LEGAL', 'ins', null, other]]);
  assert.strictEqual(group3(base, [...base, added], [...base, added])[0].kind, 'AGREED');
  assert.strictEqual(group3(base, [...base, added], [...base, `${added} Thời hạn 10 ngày.`])[0].kind, 'CONFLICT');
  const removed = group3(base, base.filter((_, i) => i !== 2), null);
  assert.deepStrictEqual(of(removed), [['FINANCE', 'del', base[2]]]);
});

test('xóa một đoạn và sửa đoạn kế không ghép nhầm', () => {
  const next = 'Mức phạt chậm giao hàng là 5% giá trị phần vi phạm.';
  const finance = [...base.slice(0, 2), base[3], next, base[5]];
  assert.deepStrictEqual(group3(base, finance, null).map((i) => [i.base, i.finance]), [[base[2], ''], [base[4], next]]);
});

test('chỉ có một bên thì vẫn ra khác biệt hai chiều; không đổi thì rỗng', () => {
  const items = group3(base, null, edit(base, 5, 'Hai bên không phải giữ bí mật.'));
  assert.deepStrictEqual(items.map((i) => i.kind), ['LEGAL']);
  assert.deepStrictEqual(group3(base, base, base), []);
  assert.strictEqual(topicOf('', 'Đoạn chung chung'), 'Khác');
});

const file = (id, kind, round, uploadedBy, name = 'hop-dong.docx') => ({ id, kind, round, uploadedBy, name, related: false });
const parts = [{ part: 'FINANCE', assigneeId: 2 }, { part: 'LEGAL', assigneeId: null }];
const canReview = (id, part) => id === 3 && part.part === 'LEGAL';

test('chọn bản gốc và bản mới nhất của từng phần', () => {
  const files = [
    file(1, 'REQUESTER', 1, 1), file(2, 'REQUESTER', 1, 1, 'bang-gia.xlsx'),
    file(3, 'REVIEWER', 1, 2), file(4, 'REVIEWER', 1, 2), file(5, 'REVIEWER', 1, 3, 'hop-dong-phap-che.docx'), file(6, 'REVIEWER', 1, 9),
    file(7, 'REQUESTER', 2, 1),
  ];
  const picked = pickVersions(files, parts, canReview);
  assert.deepStrictEqual([picked.base.id, picked.finance.id, picked.legal.id], [1, 4, 5]);
  assert.deepStrictEqual(picked.history.map((f) => f.id), [1, 7]);
  // Góp ý của cả hai bên dựa trên vòng 2 thì bản gốc là bản vòng 2.
  const later = pickVersions([...files, file(8, 'REVIEWER', 2, 2), file(9, 'REVIEWER', 2, 3)], parts, canReview);
  assert.deepStrictEqual([later.base.id, later.finance.id, later.legal.id, later.mixedRounds], [7, 8, 9, false]);
});

test('chưa đủ tệp thì trả rỗng', () => {
  assert.strictEqual(pickVersions([], parts, canReview).base, null);
  const picked = pickVersions([file(1, 'REQUESTER', 1, 1)], parts, canReview);
  assert.deepStrictEqual([picked.base.id, picked.finance, picked.legal], [1, null, null]);
});
