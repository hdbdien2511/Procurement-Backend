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

// Vai trò có ít nhất một trong các quyền.
async function roleCodesWith(c, permissions) {
  const r = await c.query('SELECT DISTINCT role_code FROM role_permissions WHERE permission_code = ANY($1)', [permissions]);
  return r.rows.map((x) => x.role_code);
}

module.exports = { businessUsers, roleCodesWith, rolesWithPermission };
