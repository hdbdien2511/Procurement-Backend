// Nhận điều khoản tự gia hạn và kỳ rà soát hàng năm của FAD, Pháp chế.
require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { annualReview, currentEnd, detectRenewal } = require('../src/modules/contracts/renewal');
const { dueItems } = require('../src/modules/contracts/reminder-rules');
const { buildReport } = require('../src/modules/contracts/report');

const record = (over = {}) => ({
  id: 1, number: 'HD-1', supplierName: 'A', state: 'ACTIVE', amount: 1000, currency: 'VND', signedDate: '2025-06-30',
  startDate: '2025-07-01', endDate: '2026-06-30', autoRenew: true, noticeDays: 30, ownerName: null, ...over,
});

test('nhận ra các cách viết tự gia hạn và số ngày báo trước', () => {
  const yes = [
    'Hợp đồng được tự động gia hạn thêm 12 tháng.',
    'Hết thời hạn trên, Hợp đồng mặc nhiên được gia hạn.',
    'Nếu không bên nào thông báo chấm dứt trước 45 (bốn mươi lăm) ngày thì Hợp đồng tiếp tục có hiệu lực thêm 01 năm.',
    'This Agreement shall automatically renew for successive one-year terms.',
  ];
  for (const line of yes) assert.ok(detectRenewal(['Điều 5.', line]), line);
  assert.equal(detectRenewal([yes[2]]).noticeDays, 45);
  const no = [
    'Hợp đồng không tự động gia hạn.',
    'Hợp đồng không được tự động gia hạn, trừ khi hai bên ký phụ lục.',
    'Việc gia hạn phải được lập thành phụ lục do hai bên ký.',
  ];
  for (const line of no) assert.equal(detectRenewal([line]), null, line);
});

test('kỳ rà soát: chưa đến, đến kỳ, quá hạn, xong và không trôi mất kỳ trước', () => {
  const at = (today, reviews = []) => annualReview(record(), reviews, today);
  assert.equal(at('2027-01-15').cycle, '2027-06-30');
  assert.equal(at('2027-01-15').status, 'NOT_YET');
  assert.equal(at('2027-04-15').status, 'DUE');
  assert.equal(at('2027-06-10').status, 'LATE');
  const both = ['FAD', 'LEGAL'].map((side) => ({ cycle: '2027-06-30', side }));
  assert.equal(at('2027-04-15', both).status, 'DONE');
  assert.deepEqual([at('2027-08-01').cycle, at('2027-08-01').status], ['2027-06-30', 'LATE']);
  assert.equal(at('2027-08-01', both).cycle, '2028-06-30');
  assert.equal(annualReview(record({ autoRenew: false }), [], '2027-04-15'), null);
  assert.equal(currentEnd(record(), '2027-01-15'), '2027-06-30');
});

test('nhắc đúng bên còn thiếu ý kiến; báo cáo không coi hợp đồng tự gia hạn là hết hiệu lực', () => {
  const reviews = [{ recordId: 1, cycle: '2027-06-30', side: 'FAD' }];
  const items = dueItems([record()], [], '2027-04-15', reviews).filter((i) => i.key.includes(':review:'));
  assert.deepEqual(items.map((i) => i.side), ['LEGAL']);
  const [contract] = buildReport({ records: [record()], milestones: [], cases: [], today: '2027-04-15', reviews }).contracts;
  const codes = contract.flags.map((f) => f.code);
  assert.ok(codes.includes('REVIEW_DUE'));
  assert.ok(!codes.includes('EXPIRED_OPEN'));
});
