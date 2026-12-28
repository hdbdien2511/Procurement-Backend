const test = require('node:test');
const assert = require('node:assert/strict');
const { STANDARD, rankOf, result, snapshot, summarize, validateExtra, validateScores } = require('../src/modules/suppliers/scoring');

const extra = [{ name: 'Tiến độ', weight: 20 }, { name: 'Hỗ trợ', weight: 10 }];
const criteria = snapshot(extra);
const all = (n) => Object.fromEntries(criteria.map((c) => [c.key, n]));

test('tiêu chuẩn 70%, bản chụp đủ 100%', () => {
  assert.equal(STANDARD.reduce((s, c) => s + c.weight, 0), 70);
  assert.equal(criteria.reduce((s, c) => s + c.weight, 0), 100);
});

test('tiêu chí mở rộng: 2-4 mục, tổng đúng 30, không trùng tên', () => {
  assert.equal(validateExtra(extra), null);
  assert.ok(validateExtra([{ name: 'A', weight: 30 }]));
  assert.ok(validateExtra([1, 2, 3, 4, 5].map((i) => ({ name: `T${i}`, weight: 6 }))));
  assert.ok(validateExtra([{ name: 'A', weight: 20 }, { name: 'B', weight: 9 }]));
  assert.ok(validateExtra([{ name: 'A', weight: 20 }, { name: 'a ', weight: 10 }]));
  assert.ok(validateExtra([{ name: 'Chất lượng', weight: 20 }, { name: 'B', weight: 10 }]));
  assert.ok(validateExtra([{ name: 'A', weight: 29.5 }, { name: 'B', weight: 0.5 }]));
});

test('điểm phải đủ tiêu chí, nguyên 1-10', () => {
  assert.equal(validateScores(criteria, all(10)), null);
  for (const bad of [0, 11, 7.5, undefined]) assert.ok(validateScores(criteria, { ...all(8), price: bad }), String(bad));
});

test('biên xếp hạng', () => {
  assert.deepEqual([8, 7.9, 7, 6.9, 6, 5.9].map(rankOf), ['A', 'B', 'B', 'C', 'C', 'A*']);
});

test('làm tròn 1 chữ số rồi xếp hạng: 7,95 thành A, 5,95 thành C', () => {
  // price 15% và quality 15%: hạ 1 điểm một tiêu chí 10% làm giảm 0,1; hai phiếu cho trung bình lẻ nửa.
  const lower = (base, key) => ({ ...all(base), [key]: base - 1 });
  assert.deepEqual(result(criteria, [all(8), lower(8, 'security')]), { score: 8, rank: 'A' });
  assert.deepEqual(result(criteria, [all(6), lower(6, 'security')]), { score: 6, rank: 'C' });
  assert.equal(result(criteria, []), null);
});

test('tổng điểm = 90% người dùng chấm + 10% FAD, đúng công thức biểu mẫu', () => {
  assert.deepEqual(result(criteria, [all(8)], { document: 10, credit: 10 }), { score: 8.2, rank: 'A' });
  assert.deepEqual(result(criteria, [all(8), all(6)], { document: 5, credit: 6 }), { score: 6.9, rank: 'C' });
  const s = summarize(criteria, [all(8), all(6)], 10, 9);
  assert.equal(s.level1, 7);
  assert.equal(s.level2, 9.5);
  assert.equal(s.averages[0].score, 7);
  assert.equal(summarize(criteria, [all(7)], null, null).level2, null);
});
