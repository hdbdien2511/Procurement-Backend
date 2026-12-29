// Tra cứu người dùng và vai trò cho module khác.
// Người tham gia được nghiệp vụ: đang hoạt động, không phải tài khoản quản trị.
async function businessUsers(c) {
  const r = await c.query(
    `SELECT u.id, u.full_name AS "fullName" FROM users u
     WHERE u.active AND NOT EXISTS (
       SELECT 1 FROM user_roles ur JOIN roles r ON r.code = ur.role_code WHERE ur.user_id = u.id AND r.is_system)
     ORDER BY u.full_name`,
  );
  return r.rows;
}

// Vai trò nghiệp vụ đang hoạt động có quyền này.
async function rolesWithPermission(c, permission) {
  const r = await c.query(
    `SELECT r.code, r.name FROM roles r JOIN role_permissions p ON p.role_code = r.code
     WHERE p.permission_code = $1 AND r.active AND NOT r.is_system ORDER BY r.code`,
    [permission],
  );
  return r.rows;
}

// Vai trò được đính bản ký ngân sách: người áp dụng, hoặc người lập được phiếu của mọi Phòng ban.
async function budgetSignerRoles(c) {
  const r = await c.query(
    `SELECT DISTINCT r.code, r.name FROM roles r JOIN role_permissions p ON p.role_code = r.code
     WHERE r.active AND NOT r.is_system
       AND (p.permission_code = 'budget_plan.apply' OR (p.permission_code = 'budget_plan.edit' AND r.read_all)) ORDER BY r.code`,
  );
  return r.rows;
}

// Vai trò có ít nhất một trong các quyền.
async function roleCodesWith(c, permissions) {
  const r = await c.query('SELECT DISTINCT role_code FROM role_permissions WHERE permission_code = ANY($1)', [permissions]);
  return r.rows.map((x) => x.role_code);
}

// Người đang hoạt động giữ vai trò, trong phạm vi Phòng ban (vai trò đọc toàn công ty thì không xét phạm vi).
async function roleHolders(c, role, division) {
  const r = await c.query(
    `SELECT u.id FROM users u
     JOIN user_roles ur ON ur.user_id = u.id
     JOIN roles r ON r.code = ur.role_code AND r.active
     WHERE u.active AND r.code = $1
       AND ($2::text IS NULL OR r.read_all OR EXISTS (SELECT 1 FROM user_scopes s WHERE s.user_id = u.id AND s.division = $2))`,
    [role, division || null],
  );
  return r.rows.map((x) => x.id);
}

module.exports = { budgetSignerRoles, businessUsers, roleCodesWith, roleHolders, rolesWithPermission };
