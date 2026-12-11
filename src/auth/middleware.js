const jwt = require('jsonwebtoken');
const { config } = require('../config');
const { pool } = require('../db');
const { HttpError } = require('../http');

const GLOBAL_SCOPE_ROLES = ['FAD_BUDGET', 'APPROVER', 'EXECUTIVE', 'INTERNAL_AUDITOR'];

const passwordVersion = (changedAt) => (changedAt ? changedAt.getTime() : 0);

function hasGlobalScope(user) {
  return user.roles.some((r) => GLOBAL_SCOPE_ROLES.includes(r));
}

function canAccessDivision(user, division) {
  return hasGlobalScope(user) || user.divisions.includes(division);
}

function assertDivision(user, division) {
  if (!canAccessDivision(user, division)) {
    throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Bạn không có quyền với Khối/Phòng ban này.');
  }
}

// Quyền ghi: FAD_BUDGET quản trị ngân sách mọi Khối, vai trò khác chỉ trong Khối được gán.
function assertWriteDivision(user, division) {
  if (!user.roles.includes('FAD_BUDGET') && !user.divisions.includes(division)) {
    throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Bạn không có quyền với Khối/Phòng ban này.');
  }
}

async function authenticate(req, _res, next) {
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
      jti,
      exp: Number(payload.exp),
    };
    next();
  } catch (e) {
    next(e);
  }
}

function requireRole(...roles) {
  return (req, _res, next) => {
    const user = req.user;
    if (!user) return next(new HttpError(401, 'UNAUTHENTICATED', 'Chưa đăng nhập.'));
    if (!user.roles.some((r) => roles.includes(r))) {
      return next(new HttpError(403, 'FORBIDDEN_ROLE', 'Bạn không có quyền thực hiện thao tác này.'));
    }
    next();
  };
}

module.exports = { hasGlobalScope, canAccessDivision, assertDivision, assertWriteDivision, passwordVersion, authenticate, requireRole };
