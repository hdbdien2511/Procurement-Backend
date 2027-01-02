// 11 bước của quy trình ngân sách, suy ra từ trạng thái kỳ, phiếu, giao việc, gói trình. Không phụ thuộc DB.

const STEPS = [
  { step: 1, job: 'FAD lập', role: 'FAD lập' },
  { step: 2, job: 'FAD duyệt', role: 'FAD duyệt' },
  { step: 3, job: 'Giao việc', role: 'GĐNV, TPNV' },
  { step: 4, job: 'Lập, nộp', role: 'Chuyên viên' },
  { step: 5, job: 'GĐNV rà soát', role: 'GĐNV, TPNV' },
  { step: 6, job: 'FAD rà soát', role: 'FAD lập, FAD duyệt' },
  { step: 7, job: 'GĐNV xác nhận', role: 'GĐNV' },
  { step: 8, job: 'GĐĐH duyệt', role: 'GĐĐH Khối' },
  { step: 9, job: 'Tổng hợp, CFO duyệt', role: 'FAD, CFO' },
  { step: 10, job: 'CEO, HĐQT, ĐHĐCĐ', role: 'FAD ghi nhận' },
  { step: 11, job: 'Ban hành', role: 'FAD' },
];
const DONE = STEPS.length + 1;

// Bước quy trình (5 đến 8) ứng với bước thứ index của luồng duyệt đã cấu hình.
function flowStepNo(flow, index) {
  const role = flow?.[index]?.role || '';
  if (role === 'GROUP_DIRECTOR') return 8;
  if (role.startsWith('FAD')) return 6;
  const fadAt = (flow || []).findIndex((s) => s.role.startsWith('FAD'));
  if (fadAt < 0 || index < fadAt) return 5;
  return role === 'BUDGET_OWNER' ? 7 : 8;
}

/*
 * plan: {status, fadDraft, flow, stepIndex} hoặc null. assignments: việc đang giao. edited: Phòng ban đã lưu số.
 * pack: gói trình mới nhất chứa phiếu. Trả về 1..11, 12 khi đã ban hành, null khi phiếu bị từ chối.
 */
function currentStep({ plan, pendingPublish = false, assignments = [], edited = false, pack = null }) {
  if (!plan || plan.fadDraft) return pendingPublish ? 2 : 1;
  const open = assignments.some((a) => !a.submittedAt);
  switch (plan.status) {
    case 'DRAFT':
      if (assignments.length) return open ? 4 : 5;
      return edited ? 4 : 3;
    case 'RETURNED': return open ? 4 : 5;
    case 'PENDING': return flowStepNo(plan.flow, plan.stepIndex);
    case 'CHO_KY': return 8;
    case 'APPROVED':
      if (pack?.status === 'PENDING') return 10;
      return pack?.status === 'APPROVED' ? 11 : 9;
    case 'ACTIVE': return DONE;
    default: return null;
  }
}

// Số ngày từ today đến due (YYYY-MM-DD); âm là quá hạn.
const daysLeft = (due, today) => (due ? Math.round((Date.parse(due) - Date.parse(today)) / 86400000) : null);

module.exports = { DONE, STEPS, currentStep, daysLeft, flowStepNo };
