// Cảnh báo khi một người giữ hai vai trò đối nghịch. Một vai trò tự có cả hai quyền là do thiết kế, không cảnh báo.
const SUBMIT = ['review.submit', 'review.submit_contract'];
const REVIEW = ['review.finance', 'review.legal'];
const APPROVE = ['review_case.approve', 'review.confirm', 'review.confirm_contract'];

const PAIRS = [
  [SUBMIT, REVIEW, 'Xung đột vai trò: vừa lập hồ sơ, vừa rà soát.'],
  [SUBMIT, APPROVE, 'Xung đột vai trò: vừa lập hồ sơ, vừa phê duyệt.'],
  [REVIEW, APPROVE, 'Xung đột vai trò: vừa rà soát, vừa phê duyệt hồ sơ.'],
  [['budget_plan.edit'], ['budget_plan.approve'], 'Xung đột vai trò: vừa lập, vừa duyệt phiếu ngân sách.'],
  [['budget_adjustment.create'], ['budget_adjustment.approve'], 'Xung đột vai trò: vừa lập, vừa duyệt điều chỉnh ngân sách.'],
  [['supplier.create'], ['supplier.approve'], 'Xung đột vai trò: vừa thêm, vừa duyệt nhà cung cấp.'],
  [['supplier_list.manage'], ['supplier_list.decide'], 'Xung đột vai trò: vừa lập, vừa biểu quyết danh sách NCC.'],
];

// roles: [{code, permissions}] là các vai trò người đó đang giữ.
function roleConflicts(roles) {
  const holders = (perms) => roles.filter((r) => r.permissions.some((p) => perms.includes(p))).map((r) => r.code);
  return PAIRS.filter(([a, b]) => holders(a).some((x) => holders(b).some((y) => x !== y))).map(([, , text]) => text);
}

module.exports = { roleConflicts };
