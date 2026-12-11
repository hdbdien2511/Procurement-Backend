// Logic luồng phê duyệt, không phụ thuộc DB. Mockup dùng chung file này nên không require module khác.

// Chỉ liệt kê vai trò xem được loại hồ sơ tương ứng. SYSTEM_ADMIN không bao giờ được duyệt.
const APPROVER_ROLES = {
  budget_plan: ['BUDGET_OWNER', 'FAD_BUDGET', 'APPROVER', 'EXECUTIVE'],
  budget_adjustment: ['BUDGET_OWNER', 'FAD_BUDGET', 'APPROVER', 'EXECUTIVE'],
  supplier: ['BMS_MANAGER', 'FAD_ACCOUNTANT', 'APPROVER', 'EXECUTIVE'],
};

const MAX_STEPS = 10;

function defaultSteps(type, adHocThreshold) {
  const step = (id, name, role, minAmount = null) => ({ id, name, role, minAmount });
  return {
    budget_plan: [step('s1', 'Trưởng đơn vị duyệt', 'BUDGET_OWNER'), step('s2', 'FAD ngân sách duyệt', 'FAD_BUDGET')],
    budget_adjustment: [step('s1', 'FAD ngân sách duyệt', 'FAD_BUDGET')],
    supplier: [step('s1', 'BMS thẩm định', 'BMS_MANAGER'), step('s2', 'Người phê duyệt', 'APPROVER', adHocThreshold)],
  }[type];
}

// Trả về thông báo lỗi, hoặc null nếu cấu hình hợp lệ.
function validateSteps(type, steps) {
  const roles = APPROVER_ROLES[type];
  if (!roles) return 'Loại hồ sơ không hợp lệ.';
  if (!Array.isArray(steps) || !steps.length) return 'Luồng cần ít nhất một bước.';
  if (steps.length > MAX_STEPS) return `Luồng tối đa ${MAX_STEPS} bước.`;
  const ids = new Set();
  for (const [i, s] of steps.entries()) {
    const at = `Bước ${i + 1}`;
    if (!s || typeof s.id !== 'string' || !s.id || ids.has(s.id)) return `${at}: mã bước bị trống hoặc trùng.`;
    ids.add(s.id);
    if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > 100) return `${at}: tên bước từ 1 đến 100 ký tự.`;
    if (!roles.includes(s.role)) return `${at}: vai trò ${s.role} không được duyệt loại hồ sơ này.`;
    if (s.minAmount !== null && !(Number.isFinite(s.minAmount) && s.minAmount >= 0)) return `${at}: ngưỡng giá trị không hợp lệ.`;
  }
  if (!steps.some((s) => s.minAmount === null)) return 'Cần ít nhất một bước không đặt ngưỡng để mọi hồ sơ đều có người duyệt.';
  return null;
}

// Chụp lại các bước áp dụng cho một hồ sơ, đổi cấu hình sau đó không ảnh hưởng hồ sơ đang chạy.
function buildFlow(steps, amount) {
  return steps
    .filter((s) => s.minAmount === null || amount > s.minAmount)
    .map((s) => ({ id: s.id, name: s.name, role: s.role }));
}

// Trả về mã lỗi, hoặc null nếu người dùng được xử lý bước hiện tại.
function blockReason(flow, index, user, { creatorIds, division }) {
  const step = flow && flow[index];
  if (!step) return 'BAD_STATE';
  if (!user.roles.includes(step.role)) return 'FORBIDDEN_ROLE';
  if (step.role === 'BUDGET_OWNER' && division && !user.divisions.includes(division)) return 'FORBIDDEN_SCOPE';
  if (creatorIds.includes(user.id)) return 'SELF_APPROVAL';
  if (flow.slice(0, index).some((s) => s.actorId === user.id)) return 'ALREADY_APPROVED';
  return null;
}

const MESSAGES = {
  BAD_STATE: 'Hồ sơ không ở trạng thái chờ duyệt.',
  FORBIDDEN_ROLE: 'Bạn không có quyền duyệt ở bước hiện tại.',
  FORBIDDEN_SCOPE: 'Bạn không có quyền với Khối/Phòng ban này.',
  SELF_APPROVAL: 'Không được tự duyệt hồ sơ do chính mình lập hoặc sửa.',
  ALREADY_APPROVED: 'Bạn đã duyệt một bước trước của hồ sơ này.',
};

// Duyệt bước hiện tại: trả về flow mới, vị trí kế tiếp và cờ hoàn tất.
function advance(flow, index, userId) {
  const next = flow.map((s, i) => (i === index ? { ...s, actorId: userId } : s));
  return { flow: next, stepIndex: index + 1, done: index + 1 >= next.length };
}

module.exports = { APPROVER_ROLES, MESSAGES, advance, blockReason, buildFlow, defaultSteps, validateSteps };
