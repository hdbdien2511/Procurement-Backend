const test = require('node:test');
const assert = require('node:assert/strict');
const { deadlineKey, localDate, shouldRemind } = require('../src/modules/budget/reminder-rules');

test('NS-AC-12: nhắc từ 3 ngày trước hạn và khi quá hạn', () => {
  assert.ok(!shouldRemind('2027-03-10', '2027-03-06'));
  assert.ok(shouldRemind('2027-03-10', '2027-03-07'));
  assert.ok(shouldRemind('2027-03-10', '2027-03-20'));
  assert.ok(!shouldRemind(undefined, '2027-03-20'));
});

test('ngày nhắc tính theo giờ Việt Nam', () => {
  assert.equal(localDate(new Date('2027-03-06T18:00:00Z')), '2027-03-07');
});

test('hạn áp theo bước đang chờ', () => {
  const pending = (role) => ({ status: 'PENDING', flow: [{ role }], stepIndex: 0 });
  assert.equal(deadlineKey({ status: 'DRAFT' }), 'departmentSubmit');
  assert.equal(deadlineKey(pending('FAD_BUDGET')), 'fadReview');
  assert.equal(deadlineKey(pending('GROUP_DIRECTOR')), 'groupApproval');
  assert.equal(deadlineKey(pending('BUDGET_OWNER')), 'departmentSubmit');
});
