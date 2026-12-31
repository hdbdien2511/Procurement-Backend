// Tra cứu hồ sơ người dùng cho module khác (email, quyền hiệu lực).
const bcrypt = require('bcryptjs');
const { loadAccess } = require('./access');
const { SYSTEM_ROLES } = require('./permissions');

const PROFILE = `SELECT u.id, u.full_name AS "fullName", u.email, u.active, u.department,
    COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
    COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
  FROM users u`;

async function userProfile(c, id) {
  return (await c.query(`${PROFILE} WHERE u.id = $1`, [id])).rows[0] || null;
}

async function findUserByEmail(c, email) {
  return (await c.query(`${PROFILE} WHERE lower(u.email) = lower($1)`, [email])).rows[0] || null;
}

// Hồ sơ kèm quyền hiệu lực, cùng dạng với req.user.
async function userAccess(c, id) {
  const profile = await userProfile(c, id);
  return profile && { ...profile, ...(await loadAccess(c, id)) };
}

// Người dùng đang hoạt động có quyền này qua vai trò của chính mình.
async function usersWithPermission(c, permission) {
  const r = await c.query(
    `SELECT u.id, u.full_name AS "fullName", u.email,
            COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
            COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
     FROM users u
     WHERE u.active AND EXISTS (
       SELECT 1 FROM user_roles ur JOIN roles r ON r.code = ur.role_code JOIN role_permissions p ON p.role_code = r.code
       WHERE ur.user_id = u.id AND r.active AND NOT r.is_system AND p.permission_code = $1)
     ORDER BY u.full_name`,
    [permission],
  );
  return r.rows;
}

// Người đang hoạt động giữ quyền hệ thống này (quyền vai trò hệ thống nằm trong mã).
async function holdersOf(c, permission) {
  const codes = Object.keys(SYSTEM_ROLES).filter((code) => SYSTEM_ROLES[code].permissions.includes(permission));
  const r = await c.query(
    `SELECT u.id, u.full_name AS "fullName" FROM users u
     WHERE u.active AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.role_code = ANY($1))
     ORDER BY u.full_name`,
    [codes],
  );
  return r.rows;
}

// Xác nhận lại mật khẩu trước thao tác nhạy cảm.
async function checkPassword(c, userId, password) {
  const row = (await c.query('SELECT password_hash FROM users WHERE id = $1 AND active', [userId])).rows[0];
  return Boolean(row) && bcrypt.compare(password, row.password_hash);
}

module.exports = { checkPassword, findUserByEmail, holdersOf, userAccess, userProfile, usersWithPermission };
