// Chỉ tiêu và cảnh báo của từng hợp đồng. Hàm thuần; ngày là chuỗi yyyy-mm-dd.
// [ASSUMPTION] Các ngưỡng dưới đây là mặc định đề xuất, chờ FAD xác nhận.
const LIMITS = { expiringDays: 90, guaranteeDays: 30, noticeLeadDays: 30, payDays: 30, advancePct: 50, appendixPct: 10 };

const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
const addDays = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
const sum = (list, pick) => Math.round(list.reduce((n, x) => n + (Number(pick(x)) || 0), 0) * 100) / 100;

// level: bad phải xử lý ngay, warn cần theo dõi, info thiếu dữ liệu.
const flag = (code, group, level, text) => ({ code, group, level, text });

function payments(milestones, today) {
  const open = milestones.filter((m) => !m.paidOn);
  return {
    planned: sum(milestones, (m) => m.amount),
    paid: sum(milestones.filter((m) => m.paidOn), (m) => m.paidAmount),
    overdue: sum(open.filter((m) => m.dueDate < today), (m) => m.amount),
    dueSoon: sum(open.filter((m) => m.dueDate >= today && daysBetween(today, m.dueDate) <= LIMITS.payDays), (m) => m.amount),
    advance: sum(milestones.filter((m) => m.kind === 'TAM_UNG'), (m) => m.amount),
    unaccepted: sum(milestones.filter((m) => m.paidOn && !m.acceptedOn && m.kind !== 'TAM_UNG'), (m) => m.paidAmount),
  };
}

// appendixTotal: tổng giá trị các phụ lục cùng loại tiền; source: hồ sơ trên cổng nếu có.
function evaluate(record, { today, appendixTotal = 0, source = null }) {
  const pay = payments(record.milestones, today);
  const flags = [];
  const add = (...a) => flags.push(flag(...a));
  const active = record.state === 'ACTIVE';
  const daysLeft = record.endDate ? daysBetween(today, record.endDate) : null;

  if (active && daysLeft !== null) {
    if (daysLeft < 0) add('EXPIRED_OPEN', 'TERM', 'bad', 'Hết hiệu lực nhưng chưa thanh lý, gia hạn');
    else if (daysLeft <= LIMITS.expiringDays) add('EXPIRING', 'TERM', 'warn', `Còn ${daysLeft} ngày hết hiệu lực`);
    if (record.autoRenew && daysLeft >= 0) {
      const deadline = addDays(record.endDate, -record.noticeDays);
      const left = daysBetween(today, deadline);
      if (left < 0) add('NOTICE_PASSED', 'TERM', 'bad', 'Đã qua hạn báo không gia hạn, hợp đồng sẽ tự gia hạn');
      else if (left <= LIMITS.noticeLeadDays) add('NOTICE_DUE', 'TERM', 'warn', `Còn ${left} ngày để báo không gia hạn`);
    }
  }
  if (active && record.guaranteeExpiry) {
    const left = daysBetween(today, record.guaranteeExpiry);
    if (left < 0) add('GUARANTEE_EXPIRED', 'TERM', 'bad', 'Bảo lãnh đã hết hạn');
    else if (left <= LIMITS.guaranteeDays) add('GUARANTEE_EXPIRING', 'TERM', 'warn', `Bảo lãnh còn ${left} ngày`);
  }
  if (active && pay.overdue > 0) add('PAY_OVERDUE', 'PAY', 'bad', 'Có đợt thanh toán quá hạn');
  if (pay.unaccepted > 0) add('PAID_NO_ACCEPT', 'PAY', 'bad', 'Đã trả tiền khi chưa ghi nghiệm thu');
  if (pay.paid > record.amount) add('OVER_PAID', 'PAY', 'bad', 'Đã trả vượt giá trị hợp đồng');
  if (pay.planned > record.amount) add('OVER_PLAN', 'PAY', 'warn', 'Tổng các đợt vượt giá trị hợp đồng');
  const advancePct = record.amount > 0 ? Math.round((pay.advance / record.amount) * 100) : 0;
  if (advancePct > LIMITS.advancePct) add('ADVANCE_HIGH', 'PAY', 'warn', `Tạm ứng ${advancePct}%, trên ${LIMITS.advancePct}%`);

  if (record.signedDate && record.startDate && record.startDate < record.signedDate) add('BACKDATED', 'RULE', 'warn', 'Hiệu lực trước ngày ký');
  if (source) {
    if (record.signedDate && record.signedDate < source.createdDate) add('SIGNED_BEFORE_REVIEW', 'RULE', 'bad', 'Ký trước khi gửi rà soát');
    if (!source.sourceCaseId) add('NO_SOURCE', 'RULE', 'warn', 'Không gắn tờ trình');
  } else add('OUTSIDE', 'RULE', 'info', 'Ngoài luồng rà soát trên cổng');
  if (record.amount > 0 && appendixTotal > (record.amount * LIMITS.appendixPct) / 100) {
    add('APPENDIX_OVER', 'RULE', 'warn', `Phụ lục cộng thêm ${Math.round((appendixTotal / record.amount) * 100)}% giá trị gốc`);
  }
  if (active && (!record.endDate || !record.milestones.length)) {
    add('MISSING', 'DATA', 'info', !record.endDate ? 'Chưa khai ngày hết hiệu lực' : 'Chưa khai đợt thanh toán');
  }
  return { daysLeft, pay, advancePct, flags };
}

module.exports = { LIMITS, addDays, daysBetween, evaluate, payments };
