// Danh mục quyền và giới hạn cứng. Mockup dùng chung file này nên không require module khác.

const SUPER_ADMIN = 'SUPER_ADMIN';
const ADMIN = 'ADMIN';

// grantable: ADMIN được tick cho vai trò nghiệp vụ. Quyền hệ thống và quyền cấu hình thì không.
const PERMISSIONS = [
  ['budget_plan.view', 'Ngân sách', 'Xem phiếu dự toán', true],
  ['budget_plan.edit', 'Ngân sách', 'Lập, sửa, gửi, xóa phiếu', true],
  ['budget_plan.assign', 'Ngân sách', 'Giao Main Item, mã chi phí cho chuyên viên', true],
  ['budget_plan.import', 'Ngân sách', 'Nạp ngân sách từ file', true],
  ['budget_plan.approve', 'Ngân sách', 'Duyệt phiếu dự toán', true],
  ['budget_plan.apply', 'Ngân sách', 'Áp dụng chính thức, mở điều chỉnh', true],
  ['budget_adjustment.view', 'Điều chỉnh', 'Xem đề nghị điều chỉnh', true],
  ['budget_adjustment.create', 'Điều chỉnh', 'Lập đề nghị điều chỉnh', true],
  ['budget_adjustment.approve', 'Điều chỉnh', 'Duyệt đề nghị điều chỉnh', true],
  ['budget_package.manage', 'Ngân sách', 'Lập gói ngân sách trình cấp cao', true],
  ['budget_package.decide', 'Ngân sách', 'Ghi nhận quyết định CEO, HĐQT, ĐHĐCĐ', true],
  ['budget_cycle.manage', 'Ngân sách', 'Quản lý kỳ ngân sách, nạp thực chi', true],
  ['budget_locked.edit', 'Ngân sách', 'Sửa phiếu, hạn sau khi khóa kỳ', true],
  ['budget_control.view', 'Ngân sách', 'Xem Budget Control', true],
  ['budget_ledger.view', 'Ngân sách', 'Xem sổ biến động', true],
  ['budget_ledger.post', 'Ngân sách', 'Ghi tạm giữ, hoàn trả thử', true],
  ['supplier.view', 'Nhà cung cấp', 'Xem nhà cung cấp', true],
  ['supplier.create', 'Nhà cung cấp', 'Thêm hồ sơ nhà cung cấp', true],
  ['supplier.approve', 'Nhà cung cấp', 'Duyệt hồ sơ nhà cung cấp', true],
  ['supplier_group.manage', 'Nhà cung cấp', 'Quản lý nhóm nhà cung cấp', true],
  ['supplier_list.view', 'Nhà cung cấp', 'Xem danh mục NCC theo Phòng ban', true],
  ['supplier_list.manage', 'Nhà cung cấp', 'Cập nhật danh mục NCC của Phòng ban', true],
  ['supplier_list.approve', 'Nhà cung cấp', 'Rà soát, duyệt danh sách NCC năm', true],
  ['supplier_list.package', 'Nhà cung cấp', 'Mở kỳ, gộp danh sách trình Ban mua sắm', true],
  ['supplier_list.decide', 'Nhà cung cấp', 'Biểu quyết danh sách NCC (Ban mua sắm)', true],
  ['supplier_eval.fad', 'Đánh giá NCC', 'Chấm phần FAD: chứng từ thanh toán, công nợ', true],
  ['supplier_evaluation.view', 'Đánh giá NCC', 'Xem đợt đánh giá và điểm', true],
  ['supplier_eval.manage', 'Đánh giá NCC', 'Mở đợt, mời người chấm, cấu hình tiêu chí mở rộng', true],
  ['supplier_evaluation.approve', 'Đánh giá NCC', 'Duyệt kết quả đánh giá', true],
  ['review.submit', 'Rà soát hồ sơ', 'Gửi tờ trình của mình', true],
  ['review.submit_contract', 'Rà soát hồ sơ', 'Gửi hợp đồng, phụ lục của mình', true],
  ['review.finance', 'Rà soát hồ sơ', 'Rà soát phần tài chính', true],
  ['review.legal', 'Rà soát hồ sơ', 'Rà soát phần pháp lý', true],
  ['review.coordinate', 'Rà soát hồ sơ', 'Điều phối: phân công, gộp, mở lại, mẫu thư', true],
  ['review.audit', 'Rà soát hồ sơ', 'Xem mọi hồ sơ rà soát (chỉ đọc)', true],
  ['review.confirm', 'Rà soát hồ sơ', 'Xác nhận bản ký tờ trình, giữ chỗ ngân sách', true],
  ['review.confirm_contract', 'Rà soát hồ sơ', 'Xác nhận bản ký hợp đồng, phụ lục', true],
  ['review_case.view', 'Rà soát hồ sơ', 'Xem hồ sơ chờ mình phê duyệt', true],
  ['review_case.approve', 'Rà soát hồ sơ', 'Phê duyệt tờ trình, hợp đồng, phụ lục trên hệ thống', true],
  ['catalog.manage', 'Danh mục', 'Quản lý danh mục', true],
  ['currency.manage', 'Danh mục', 'Quản lý loại tiền, tỷ giá', true],
  ['org.manage', 'Cấu hình', 'Thiết lập Khối, Phòng ban', false],
  ['audit.view', 'Giám sát', 'Xem nhật ký truy vết', true],
  ['announcement.manage', 'Hệ thống', 'Quản lý thông báo', false],
  ['feedback.manage', 'Hệ thống', 'Xử lý báo lỗi', false],
  ['system.deploy', 'Hệ thống', 'Triển khai phiên bản mới', false],
  ['system.monitor', 'Hệ thống', 'Giám sát hạ tầng', false],
  ['user.manage', 'Hệ thống', 'Quản lý tài khoản, mật khẩu', false],
  ['mail.configure', 'Hệ thống', 'Cấu hình kết nối email', false],
  ['access.assign', 'Cấu hình', 'Gán vai trò và phạm vi Phòng ban', false],
  ['role.manage', 'Cấu hình', 'Quản lý vai trò, hạn mức', false],
  ['workflow.configure', 'Cấu hình', 'Cấu hình luồng phê duyệt', false],
  ['delegation.revoke', 'Cấu hình', 'Xem và thu hồi mọi ủy quyền', false],
  ['record.cancel', 'Cấu hình', 'Hủy hồ sơ lỗi chưa duyệt xong', false],
].map(([code, module, label, grantable]) => ({ code, module, label, grantable }));

const GRANTABLE = new Set(PERMISSIONS.filter((p) => p.grantable).map((p) => p.code));

// Quyền của hai vai trò hệ thống nằm trong mã, không đọc từ DB: sửa DB cũng không cho họ quyền nghiệp vụ.
const SYSTEM_ROLES = {
  [SUPER_ADMIN]: {
    readAll: false,
    permissions: ['user.manage', 'feedback.manage', 'announcement.manage', 'audit.view', 'system.monitor', 'system.deploy', 'mail.configure', 'org.manage'],
  },
  [ADMIN]: {
    readAll: true,
    permissions: [
      'org.manage', 'access.assign', 'role.manage', 'workflow.configure', 'delegation.revoke', 'record.cancel',
      'catalog.manage', 'currency.manage', 'announcement.manage', 'audit.view',
      'budget_plan.view', 'budget_adjustment.view', 'budget_control.view', 'budget_ledger.view', 'supplier.view',
      'supplier_evaluation.view', 'supplier_list.view',
      // Ngoại lệ duy nhất được đụng số liệu: sửa phiếu chưa áp dụng của kỳ đã khóa.
      'budget_locked.edit',
    ],
  },
};

const APPROVE_TYPES = ['budget_plan', 'budget_adjustment', 'supplier', 'supplier_evaluation', 'supplier_list'];

const isSystemRole = (code) => Object.prototype.hasOwnProperty.call(SYSTEM_ROLES, code);

// Trả về thông báo lỗi, hoặc null nếu bộ quyền của một vai trò nghiệp vụ hợp lệ.
function validateGrant(permissions) {
  const set = new Set(permissions);
  for (const p of set) {
    if (!GRANTABLE.has(p)) return `Không được cấp quyền ${p} cho vai trò nghiệp vụ.`;
    const [type, action] = p.split('.');
    if (action === 'approve' && !set.has(`${type}.view`)) return `Quyền duyệt cần kèm quyền xem (${type}.view).`;
  }
  return null;
}

/*
 * Tính quyền hiệu lực của một người dùng.
 * roles: [{code, readAll, writeAll, permissions, limits: {type: số tiền}}] là các vai trò đang hoạt động người đó giữ.
 * delegations: [{fromUserId, role: {cùng dạng}, divisions}] là ủy quyền còn hiệu lực người đó nhận.
 */
function buildAccess(roles, delegations = []) {
  const system = roles.find((r) => isSystemRole(r.code));
  if (system) {
    const def = SYSTEM_ROLES[system.code];
    return {
      isSystem: true, permissions: [...def.permissions], readAll: def.readAll, writeAll: false,
      rolePerms: {}, globalRoles: [], limits: {}, delegations: [], delegatedReadAll: false, delegatedDivisions: [],
    };
  }

  const permissions = new Set();
  const rolePerms = {};
  const limits = {};
  const globalRoles = new Set();
  const add = (role, list) => {
    rolePerms[role.code] = list;
    if (role.limits) limits[role.code] = role.limits;
    if (role.readAll) globalRoles.add(role.code);
    list.forEach((p) => permissions.add(p));
  };
  for (const r of roles) add(r, r.permissions.filter((p) => GRANTABLE.has(p)));

  // Người nhận ủy quyền chỉ có thêm quyền xem và duyệt, không có quyền lập hay sửa.
  const active = [];
  const delegatedDivisions = new Set();
  let delegatedReadAll = false;
  for (const d of delegations) {
    if (isSystemRole(d.role.code)) continue;
    const approve = d.role.permissions.filter((p) => GRANTABLE.has(p) && p.endsWith('.approve'));
    if (!approve.length) continue;
    const list = approve.flatMap((p) => [p, p.replace('.approve', '.view')]);
    if (!rolePerms[d.role.code]) add(d.role, list);
    else list.forEach((p) => permissions.add(p));
    active.push({ fromUserId: d.fromUserId, role: d.role.code, divisions: d.divisions });
    if (d.role.readAll) delegatedReadAll = true;
    else d.divisions.forEach((x) => delegatedDivisions.add(x));
  }

  return {
    isSystem: false,
    permissions: [...permissions],
    readAll: roles.some((r) => r.readAll),
    writeAll: roles.some((r) => r.writeAll),
    rolePerms,
    globalRoles: [...globalRoles],
    limits,
    delegations: active,
    delegatedReadAll,
    delegatedDivisions: [...delegatedDivisions],
  };
}

module.exports = {
  ADMIN, APPROVE_TYPES, PERMISSIONS, SUPER_ADMIN, SYSTEM_ROLES, buildAccess, isSystemRole, validateGrant,
};
