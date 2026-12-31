// Quy tắc thuần của luồng rà soát trên app: trao đổi, bản ký cuối, hạn xử lý.
require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { canResolve } = require('../src/modules/review/discussion');
const { SLA_HOURS, TALK_STATUSES, awaitsFinalCopy, canRemoveFile, relation, signingOpen } = require('../src/modules/review/rules');

test('hạn mặc định trong khoảng 3-5 ngày làm việc (L-04)', () => {
  for (const hours of Object.values(SLA_HOURS)) assert.ok(hours >= 24 && hours <= 40);
});

test('chỉ người mở chuỗi hoặc điều phối đóng được chuỗi, không đóng ghi chú hay câu trả lời', () => {
  const thread = { authorId: 1, status: 'OPEN', parentId: null };
  assert.ok(canResolve(1, {}, thread));
  assert.ok(canResolve(2, { coordinator: true }, thread));
  assert.ok(!canResolve(2, {}, thread));
  assert.ok(!canResolve(1, {}, { ...thread, status: 'NOTE' }));
  assert.ok(!canResolve(1, {}, { ...thread, parentId: 9 }));
});

test('bản ký cuối: hợp đồng đã duyệt còn nhận bản ký, tờ trình thì không', () => {
  const contract = { docType: 'HOP_DONG', status: 'DA_KY_DUYET', round: 1 };
  assert.ok(awaitsFinalCopy(contract) && signingOpen(contract));
  assert.ok(!signingOpen({ ...contract, docType: 'TO_TRINH' }));
  assert.ok(!signingOpen({ ...contract, status: 'HOAN_TAT' }));
  assert.ok(canRemoveFile(1, contract, { uploadedBy: 1, kind: 'SIGNED', round: 1 }, [], 1));
  assert.ok(!canRemoveFile(1, { ...contract, status: 'HOAN_TAT' }, { uploadedBy: 1, kind: 'SIGNED', round: 1 }, [], 1));
  const fad = { id: 2, roles: ['FAD_BUDGET'], permissions: ['review.confirm_contract'] };
  assert.equal(relation(fad, 1, 'HOP_DONG', [], 'HOAN_TAT').canView, true);
});

test('trao đổi được ở mọi trạng thái chưa kết thúc', () => {
  assert.ok(TALK_STATUSES.includes('CHO_DUYET'));
  for (const s of ['TU_CHOI', 'DA_HUY', 'DA_GOP', 'HOAN_TAT']) assert.ok(!TALK_STATUSES.includes(s), s);
});
