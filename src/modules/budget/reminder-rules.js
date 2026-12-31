// Quy tắc nhắc hạn của kỳ ngân sách. Không phụ thuộc DB.
const REMIND_BEFORE_DAYS = 3;
const DAY = 86400000;

// Ngày theo giờ Việt Nam, dạng YYYY-MM-DD.
const localDate = (now) => new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);

// Nhắc từ 3 ngày trước hạn, và tiếp tục nhắc khi đã quá hạn.
function shouldRemind(deadline, today) {
  if (!deadline) return false;
  return (Date.parse(deadline) - Date.parse(today)) / DAY <= REMIND_BEFORE_DAYS;
}

// Mốc hạn áp cho một phiếu, theo bước đang chờ.
function deadlineKey(plan) {
  if (plan.status !== 'PENDING') return 'departmentSubmit';
  const step = plan.flow?.[plan.stepIndex];
  // ADMIN đặt mốc theo từng bước; để trống thì suy ra từ vai trò.
  if (step?.deadlineKey) return step.deadlineKey;
  const role = step?.role;
  if (role === 'FAD_BUDGET') return 'fadReview';
  if (role === 'GROUP_DIRECTOR') return 'groupApproval';
  return 'departmentSubmit';
}

module.exports = { deadlineKey, localDate, shouldRemind };
