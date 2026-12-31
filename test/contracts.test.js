// Chỉ tiêu, cảnh báo và ghép dữ liệu của báo cáo theo dõi hợp đồng.
require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../src/modules/contracts/metrics');
const { buildReport } = require('../src/modules/contracts/report');

const today = '2026-12-31';
const record = (over = {}) => ({
  id: 1, caseId: null, state: 'ACTIVE', amount: 1000, currency: 'VND', signedDate: '2026-01-10', startDate: '2026-01-10',
  endDate: '2027-12-31', autoRenew: false, noticeDays: 0, guaranteeExpiry: null, milestones: [], ...over,
});
const pay = (over = {}) => ({ kind: 'THANH_TOAN', title: 'Đợt', dueDate: '2027-06-01', amount: 100, acceptedOn: null, paidOn: null, paidAmount: null, ...over });
const codes = (over, extra = {}) => evaluate(record(over), { today, ...extra }).flags.map((f) => f.code).filter((c) => c !== 'OUTSIDE');

test('hạn hợp đồng, báo không gia hạn và bảo lãnh', () => {
  const milestones = [pay()];
  assert.deepEqual(codes({ milestones }), []);
  assert.deepEqual(codes({ milestones, endDate: '2026-12-01' }), ['EXPIRED_OPEN']);
  assert.deepEqual(codes({ milestones, endDate: '2027-02-01' }), ['EXPIRING']);
  assert.deepEqual(codes({ milestones, endDate: '2027-02-01', autoRenew: true, noticeDays: 45 }), ['EXPIRING', 'NOTICE_PASSED']);
  assert.deepEqual(codes({ milestones, endDate: '2027-02-01', autoRenew: true, noticeDays: 15 }), ['EXPIRING', 'NOTICE_DUE']);
  assert.deepEqual(codes({ milestones, guaranteeExpiry: '2027-01-10' }), ['GUARANTEE_EXPIRING']);
  assert.deepEqual(codes({ milestones: [], endDate: '2026-12-01', state: 'CLOSED' }), []);
});

test('thanh toán: quá hạn, trả khi chưa nghiệm thu, vượt giá trị, tạm ứng cao', () => {
  const late = pay({ dueDate: '2026-12-01' });
  const unaccepted = pay({ paidOn: '2026-11-01', paidAmount: 1200 });
  const advance = pay({ kind: 'TAM_UNG', amount: 600 });
  assert.deepEqual(codes({ milestones: [late] }), ['PAY_OVERDUE']);
  assert.deepEqual(codes({ milestones: [unaccepted] }), ['PAID_NO_ACCEPT', 'OVER_PAID']);
  assert.deepEqual(codes({ milestones: [advance, pay({ amount: 500 })] }), ['OVER_PLAN', 'ADVANCE_HIGH']);
});

test('tuân thủ: ký trước khi rà soát, hiệu lực trước ngày ký, không tờ trình, phụ lục vượt 10%', () => {
  const milestones = [pay()];
  const source = { createdDate: '2026-02-01', sourceCaseId: null };
  assert.deepEqual(codes({ milestones, startDate: '2026-01-01' }, { source, appendixTotal: 150 }),
    ['BACKDATED', 'SIGNED_BEFORE_REVIEW', 'NO_SOURCE', 'APPENDIX_OVER']);
});

test('hợp đồng đã ký trên cổng chưa khai vẫn hiện, hồ sơ đang xử lý tách riêng', () => {
  const base = { docType: 'HOP_DONG', title: 't', currency: 'VND', createdDate: '2026-12-01', updatedDate: '2026-12-21', round: 1, sourceCaseId: 9 };
  const out = buildReport({
    today,
    records: [],
    milestones: [],
    cases: [
      { ...base, id: 1, code: 'REV-1', status: 'HOAN_TAT', signedAmount: 500, signedDate: '2026-12-15', confirmedDate: '2026-12-16' },
      { ...base, id: 2, code: 'REV-2', status: 'DANG_REVIEW', amount: 70, overdue: true },
      { ...base, id: 3, code: 'REV-3', status: 'TU_CHOI' },
    ],
  });
  assert.equal(out.contracts.length, 1);
  assert.equal(out.contracts[0].amount, 500);
  assert.equal(out.contracts[0].cycleDays, 15);
  assert.deepEqual(out.contracts[0].flags.map((f) => f.code), ['MISSING']);
  assert.deepEqual(out.pipeline.map((p) => [p.code, p.openDays, p.idleDays]), [['REV-2', 30, 10]]);
});
