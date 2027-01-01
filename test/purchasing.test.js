const test = require('node:test');
const assert = require('node:assert/strict');
const { contractUsable, routeOf } = require('../src/modules/purchasing/rules');

const set = { threshold: 10000000, recurringCodes: ['DIEN'] };
const route = (amount, costCode = 'VPP', contractId = null) => routeOf({ amount, costCode, contractId }, set);

test('dưới ngưỡng đi thẳng, từ ngưỡng phải có tờ trình', () => {
  assert.equal(route(9999999), 'DIRECT');
  assert.equal(route(10000000), 'PROPOSAL');
});

test('chi theo hợp đồng hoặc mã định kỳ không cần tờ trình dù giá trị lớn', () => {
  assert.equal(route(500000000, 'VPP', 3), 'CONTRACT');
  assert.equal(route(500000000, 'DIEN'), 'CONTRACT');
});

test('hợp đồng hết hạn chỉ chi được khi tự gia hạn', () => {
  assert.equal(contractUsable({ endDate: '2026-12-31', autoRenew: false }, '2027-01-02'), false);
  assert.equal(contractUsable({ endDate: '2026-12-31', autoRenew: true }, '2027-01-02'), true);
  assert.equal(contractUsable({ endDate: '2027-01-02', autoRenew: false }, '2027-01-02'), true);
  assert.equal(contractUsable({ endDate: null, autoRenew: false }, '2027-01-02'), true);
});
