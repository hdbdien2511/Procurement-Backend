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

// Phần đã giao có hạn riêng đến lúc nhắc, gom theo người. assignments: [{userId, dueAt, submittedAt, ...}].
function dueParts(assignments, today) {
  const byUser = new Map();
  for (const a of assignments) {
    if (a.submittedAt || !shouldRemind(a.dueAt, today)) continue;
    const item = byUser.get(a.userId) || { userId: a.userId, parts: [], dueAt: a.dueAt };
    item.parts.push(a.costCode || a.budgetLevel);
    if (a.dueAt < item.dueAt) item.dueAt = a.dueAt;
    byUser.set(a.userId, item);
  }
  return [...byUser.values()].map((x) => ({ ...x, overdue: x.dueAt < today }));
}

module.exports = { deadlineKey, dueParts, localDate, shouldRemind };
