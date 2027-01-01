// Tờ trình, hợp đồng phải có giá trị; tờ trình phải có mã ngân sách đang dùng. Phụ lục không ràng buộc.
const { findCostCode } = require('../catalog/index');
const { HttpError } = require('../../shared/http');

const NEEDS_AMOUNT = ['TO_TRINH', 'HOP_DONG'];

// codeOk: mã ngân sách trên hồ sơ có đang dùng và thuộc Phòng ban của hồ sơ hay không.
function gapOf(kase, codeOk) {
  const amount = NEEDS_AMOUNT.includes(kase.docType) && !(Number(kase.amount) > 0);
  const budgetCode = kase.docType === 'TO_TRINH' && !codeOk;
  return amount || budgetCode ? { amount, budgetCode } : null;
}

const valueGap = async (c, kase) => gapOf(kase, Boolean(kase.budgetCode && await findCostCode(c, kase.budgetCode, kase.division)));

// wrong: {code, allowed} khi người dùng có nhập mã nhưng Phòng ban không dùng được, để báo đúng lỗi.
function gapText(gap, wrong) {
  if (gap.budgetCode && wrong?.code) {
    const list = wrong.allowed.slice(0, 10).join(', ');
    return `${gap.amount ? 'Hồ sơ còn thiếu giá trị hồ sơ. ' : ''}Mã ngân sách ${wrong.code} không dùng được cho Phòng ban.${list ? ` Chọn một trong: ${list}.` : ''}`;
  }
  const missing = [gap.amount && 'giá trị hồ sơ', gap.budgetCode && 'mã ngân sách đang dùng của Phòng ban'].filter(Boolean);
  return `Hồ sơ còn thiếu ${missing.join(' và ')}.`;
}

// Chặn trình duyệt, phê duyệt, xác nhận ký. Hồ sơ vào bằng email hoặc có từ trước được bổ sung rồi đi tiếp.
async function assertValue(c, kase) {
  const gap = await valueGap(c, kase);
  if (gap) throw new HttpError(409, 'VALUE_MISSING', `${gapText(gap)} Người đề xuất hoặc điều phối bổ sung trước khi đi tiếp.`);
}

module.exports = { assertValue, gapOf, gapText, valueGap };
