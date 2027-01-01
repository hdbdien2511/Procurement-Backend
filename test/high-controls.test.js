const test = require('node:test');
const assert = require('node:assert/strict');
const { usableBy } = require('../src/modules/catalog/codes');
const { paymentProblem } = require('../src/modules/contracts/checks');
const { roleConflicts } = require('../src/modules/identity/role-conflicts');
const { gapOf } = require('../src/modules/review/case-value');
const { missingRaterNote } = require('../src/modules/suppliers/scoring');

test('C1: tờ trình, hợp đồng phải có giá trị; tờ trình phải có mã ngân sách', () => {
  assert.deepEqual(gapOf({ docType: 'TO_TRINH', amount: null }, false), { amount: true, budgetCode: true });
  assert.deepEqual(gapOf({ docType: 'HOP_DONG', amount: 0 }, false), { amount: true, budgetCode: false });
  assert.equal(gapOf({ docType: 'TO_TRINH', amount: 1 }, true), null);
  assert.equal(gapOf({ docType: 'PHU_LUC', amount: null }, false), null);
});

const step = (amount, paidOn = null, paidAmount = null) => ({ title: 'Đợt', amount, paidOn, paidAmount });

test('C6: chặn đợt vượt giá trị và ngày trả tương lai', () => {
  assert.match(paymentProblem({ amount: 50, milestones: [step(40), step(20)] }, '2027-01-01'), /vượt giá trị/);
  assert.match(paymentProblem({ amount: 50, milestones: [step(50, '2027-01-01', 60)] }, '2027-01-01'), /đã trả/);
  assert.match(paymentProblem({ amount: 50, milestones: [step(50, '2027-01-02', 50)] }, '2027-01-01'), /tương lai/);
  assert.equal(paymentProblem({ amount: 50, milestones: [step(30, '2027-01-01', 30), step(20)] }, '2027-01-01'), null);
});

test('C6: dữ liệu cũ đã sai không chặn sửa chỗ khác, nhưng không được sai thêm', () => {
  const old = { amount: 50, milestones: [step(90, '2027-03-01', 99)] };
  assert.equal(paymentProblem({ ...old }, '2027-01-01', old), null);
  assert.equal(paymentProblem({ amount: 50, milestones: [step(70, '2027-03-01', 70)] }, '2027-01-01', old), null);
  assert.match(paymentProblem({ amount: 50, milestones: [step(91, '2027-03-01', 99)] }, '2027-01-01', old), /vượt giá trị/);
  assert.match(paymentProblem({ amount: 40, milestones: old.milestones }, '2027-01-01', old), /vượt giá trị/);
});

test('C8: cảnh báo khi hai vai trò đối nghịch, không cảnh báo vai trò đơn', () => {
  const owner = { code: 'BUDGET_OWNER', permissions: ['budget_plan.edit', 'budget_plan.approve'] };
  assert.deepEqual(roleConflicts([owner]), []);
  const list = roleConflicts([
    { code: 'A', permissions: ['review.submit'] },
    { code: 'B', permissions: ['review.finance'] },
    { code: 'C', permissions: ['review.confirm'] },
  ]);
  assert.equal(list.length, 3);
});

test('C9: thiếu người chấm phải có lý do', () => {
  assert.deepEqual(missingRaterNote(2, 2, ''), { note: null });
  assert.match(missingRaterNote(2, 1, 'ngắn').error, /1\/2/);
  assert.match(missingRaterNote(2, 1, 'Người còn lại đã nghỉ việc').note, /nghỉ việc/);
});

test('mã đã giao đơn vị quản lý chỉ Phòng ban thuộc đơn vị đó dùng, mã chưa giao dùng chung', () => {
  const codes = [{ code: 'A', ownerDivision: 'ITD' }, { code: 'B', ownerGroup: 'CN' }, { code: 'C' }, { code: 'D', ownerGroup: 'KD' }];
  const usable = (d) => usableBy(codes, d).map((x) => x.code);
  assert.deepEqual(usable({ code: 'ITD', groupName: 'CN' }), ['A', 'B', 'C']);
  assert.deepEqual(usable({ code: 'DEV', groupName: 'CN' }), ['B', 'C']);
  assert.deepEqual(usable({ code: 'HR', groupName: null }), ['C']);
});
