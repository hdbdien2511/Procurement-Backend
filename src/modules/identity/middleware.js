const jwt = require('jsonwebtoken');
const { config } = require('../../shared/config');
const { pool } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { loadAccess } = require('./access');

const passwordVersion = (changedAt) => (changedAt ? changedAt.getTime() : 0);

// Phạm vi đọc, gồm cả phần được ủy quyền. null nghĩa là mọi Phòng ban.
function viewDivisions(user) {
  if (user.readAll || user.delegatedReadAll) return null;
  return [...new Set([...user.divisions, ...(user.delegatedDivisions || [])])];
}

function assertViewDivision(user, division) {
  const list = viewDivisions(user);
  if (list && !list.includes(division)) {
    throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Bạn không có quyền với Phòng ban này.');
  }
}

// Phạm vi thao tác theo vai trò của chính mình, không mở rộng theo ủy quyền.
function assertDivision(user, division) {
  if (!user.readAll && !user.divisions.includes(division)) {
    throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Bạn không có quyền với Phòng ban này.');
  }
}

// Quyền ghi: vai trò có write_all (mặc định FAD_BUDGET) ghi mọi Phòng ban, còn lại chỉ Phòng ban được gán.
function assertWriteDivision(user, division) {
  if (!user.writeAll && !user.divisions.includes(division)) {
    throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Bạn không có quyền với Phòng ban này.');
  }
}

const can = (user, permission) => user.permissions.includes(permission);

async function authenticate(req, _res, next) {
  // Đã xác thực ở middleware trước (đường dẫn nhận body lớn) thì không đọc DB lần nữa.
  if (req.user) return next();
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'UNAUTHENTICATED', 'Chưa đăng nhập.');

    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch {
      throw new HttpError(401, 'UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.');
    }
    const jti = String(payload.jti || '');
    const userId = Number(payload.sub);

    const revoked = await pool.query('SELECT 1 FROM revoked_tokens WHERE jti = $1', [jti]);
    if (revoked.rowCount) throw new HttpError(401, 'UNAUTHENTICATED', 'Phiên đăng nhập đã kết thúc.');

    const u = await pool.query(
      `SELECT u.id, u.username, u.full_name, u.active, u.password_changed_at,
              COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
              COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
       FROM users u WHERE u.id = $1`,
      [userId],
    );
    const row = u.rows[0];
    if (!row || !row.active) throw new HttpError(401, 'UNAUTHENTICATED', 'Tài khoản không hợp lệ.');
    if (Number(payload.pv || 0) !== passwordVersion(row.password_changed_at)) {
      throw new HttpError(401, 'UNAUTHENTICATED', 'Mật khẩu đã đổi, vui lòng đăng nhập lại.');
    }

    req.user = {
      id: row.id,
      username: row.username,
      fullName: row.full_name,
      roles: row.roles,
      divisions: row.divisions,
      ...(await loadAccess(pool, row.id)),
      jti,
      exp: Number(payload.exp),
    };
    next();
  } catch (e) {
    next(e);
  }
}

// Chỉ cần một trong các quyền được liệt kê.
function requirePermission(...permissions) {
  return (req, _res, next) => {
    const user = req.user;
    if (!user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Chưa đăng nhập.'));
    if (!permissions.some((p) => can(user, p))) {
      return next(new HttpError(403, 'FORBIDDEN_ROLE', 'Bạn không có quyền thực hiện thao tác này.'));
    }
    next();
  };
}

module.exports = {
  assertDivision, assertViewDivision, assertWriteDivision, authenticate, can, passwordVersion, requirePermission, viewDivisions,
};
