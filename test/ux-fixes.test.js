const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { isExternal } = require('../src/modules/identity/external');
const { gapText } = require('../src/modules/review/case-value');
const { validationText } = require('../src/shared/validation-text');

test('chỉ tài khoản nhà cung cấp bị coi là người ngoài', () => {
  assert.equal(isExternal({ roles: ['SUPPLIER_USER'] }), true);
  assert.equal(isExternal({ roles: ['SUPPLIER_USER', 'REQUESTER'] }), false);
  assert.equal(isExternal({ roles: [] }), false);
});

test('lỗi mặc định của zod được đổi sang tiếng Việt, câu tự đặt giữ nguyên', () => {
  const schema = z.object({
    address: z.string().min(1), amount: z.number().positive(), files: z.array(z.string()).min(1, 'Cần đính tệp bằng chứng.'),
  });
  const { error } = schema.safeParse({ address: '', amount: 0, files: [] });
  assert.equal(validationText(error), 'Địa chỉ: không được để trống. Số tiền: phải lớn hơn 0. Cần đính tệp bằng chứng.');
});

test('mã ngân sách sai được nêu tên và gợi ý mã đúng', () => {
  assert.equal(gapText({ budgetCode: true }, { code: 'X', allowed: ['A', 'B'] }), 'Mã ngân sách X không dùng được cho Phòng ban. Chọn một trong: A, B.');
  assert.match(gapText({ amount: true }), /thiếu giá trị/);
});

test('kỳ chưa phát hành mà mọi Phòng ban đã có phiếu thì vẫn mở được', () => {
  const { openOnly } = require('../src/modules/budget/cycle-rules');
  assert.equal(openOnly({ status: 'DRAFT', pending: 0, plans: 3 }), true);
  assert.equal(openOnly({ status: 'DRAFT', pending: 1, plans: 3 }), false);
  assert.equal(openOnly({ status: 'DRAFT', pending: 0, plans: 0 }), false);
  assert.equal(openOnly({ status: 'OPEN', pending: 0, plans: 3 }), false);
});
