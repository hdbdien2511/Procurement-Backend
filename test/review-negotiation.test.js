const test = require('node:test');
const assert = require('node:assert');
const { benefitOf, scheduleError } = require('../src/modules/review/negotiation');

const base = { value: 1e9, rate: 6, before: [], after: [], warrantyBefore: 0, warrantyAfter: 0, warrantyYearCost: 0, holdBefore: 0, holdAfter: 0, holdYearFee: 0, priceIncrease: 0 };
const row = (percent, days, advance = false) => ({ percent, days, advance });

test('kéo dài hạn thanh toán và giảm tạm ứng quy ra chi phí vốn', () => {
  const longer = benefitOf({ ...base, before: [row(100, 0)], after: [row(100, 30)] });
  assert.strictEqual(longer.capital, 4931507);
  const advance = benefitOf({ ...base, before: [row(50, 0, true), row(50, 90)], after: [row(30, 0, true), row(70, 90)] });
  assert.deepStrictEqual([advance.capital, advance.riskReduced, advance.total], [2958904, 2e8, 2958904]);
  // Trả sớm hơn thì ra số âm.
  assert.ok(benefitOf({ ...base, before: [row(100, 30)], after: [row(100, 0)] }).capital < 0);
});

test('bảo hành và giữ giá kéo dài', () => {
  const out = benefitOf({ ...base, warrantyBefore: 12, warrantyAfter: 24, warrantyYearCost: 5e7, holdBefore: 12, holdAfter: 36, holdYearFee: 2e8, priceIncrease: 5 });
  assert.deepStrictEqual([out.capital, out.warranty, out.priceHold, out.total], [0, 5e7, 2e7, 7e7]);
});

test('lịch thanh toán phải đủ 100% ở cả hai phía', () => {
  assert.strictEqual(scheduleError(base), null);
  assert.strictEqual(scheduleError({ before: [row(50, 0), row(50, 30)], after: [row(100, 30)] }), null);
  assert.ok(scheduleError({ before: [row(100, 0)], after: [] }));
  assert.ok(scheduleError({ before: [row(90, 0)], after: [row(100, 0)] }));
});
