const { randomUUID } = require('crypto');
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { audit, recentLogins } = require('../audit/index');
const { config } = require('../../shared/config');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { loadAccess } = require('./access');
const { clientIp, createLoginLimiter } = require('./login-limit');
const { authenticate, passwordVersion } = require('./middleware');
const { PERMISSIONS } = require('./permissions');

const authRouter = Router();

const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', 10);

const BAD_LOGIN = `Sai tên đăng nhập hoặc mật khẩu, hoặc tài khoản đang tạm khóa (sai ${config.maxLoginAttempts} lần thì khóa ${config.lockMinutes} phút).`;

// Ngưỡng theo cặp IP + tên cao hơn ngưỡng khóa tài khoản; ngưỡng theo IP chặn việc thử lần lượt nhiều tên.
const loginLimiter = createLoginLimiter({
  windowMs: config.lockMinutes * 60000,
  perUser: Math.max(10, config.maxLoginAttempts * 2),
  perIp: 100,
});

async function findUser(username) {
  const r = await pool.query(
    `SELECT u.id, u.username, u.full_name, u.password_hash, u.active, u.password_changed_at, COALESCE(u.locked_until > now(), false) AS locked,
            COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
            COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
     FROM users u WHERE lower(u.username) = lower($1)`,
    [username],
  );
  return r.rows[0];
}

// Phần quyền giao diện cần để ẩn hiện; server vẫn kiểm tra lại mọi request.
const publicAccess = (a) => ({ permissions: a.permissions, writeAll: a.writeAll });

const session = async (row) => ({
  token: signToken(row.id, row.password_changed_at),
  user: {
    id: row.id, username: row.username, fullName: row.full_name, roles: row.roles, divisions: row.divisions,
    ...publicAccess(await loadAccess(pool, row.id)),
  },
});

async function registerFailure(userId) {
  await pool.query(
    `UPDATE users SET
       failed_attempts = CASE WHEN failed_attempts + 1 >= $2 THEN 0 ELSE failed_attempts + 1 END,
       locked_until = CASE WHEN failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
     WHERE id = $1`,
    [userId, config.maxLoginAttempts, config.lockMinutes],
  );
}

function signToken(userId, changedAt) {
  return jwt.sign({ sub: String(userId), jti: randomUUID(), pv: passwordVersion(changedAt) }, config.jwtSecret, {
    expiresIn: config.jwtExpiresIn,
  });
}

const loginSchema = z.object({
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

authRouter.post(
  '/login',
  h(async (req, res) => {
    const { username, password } = loginSchema.parse(req.body);
    const limit = loginLimiter.attempt(clientIp(req), username);
    if (limit.retryAfter) {
      res.set('Retry-After', String(limit.retryAfter));
      throw new HttpError(429, 'TOO_MANY_ATTEMPTS', `Đăng nhập sai quá nhiều lần. Thử lại sau ${Math.ceil(limit.retryAfter / 60)} phút.`);
    }
    const row = await findUser(username);
    const ok = await bcrypt.compare(password, row ? row.password_hash : DUMMY_HASH);
    if (!row || !row.active || row.locked || !ok) {
      if (row && !row.locked && !ok) await registerFailure(row.id);
      await audit(pool, row ? row.id : null, 'LOGIN_FAILED', 'user', username, null, null);
      throw new HttpError(401, 'BAD_CREDENTIALS', BAD_LOGIN);
    }
    limit.success();
    await pool.query('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [row.id]);
    await audit(pool, row.id, 'LOGIN', 'user', row.id, null, null);
    res.json(await session(row));
  }),
);

authRouter.get('/config', (req, res) => res.json({ ssoMock: config.ssoMock }));

authRouter.post(
  '/sso-mock',
  h(async (req, res) => {
    if (!config.ssoMock) throw new HttpError(404, 'NOT_FOUND', 'SSO mô phỏng đang tắt.');
    const { username } = loginSchema.pick({ username: true }).parse(req.body);
    const row = await findUser(username);
    if (!row || !row.active || row.locked) {
      await audit(pool, row ? row.id : null, 'LOGIN_FAILED', 'user', username, null, null);
      throw new HttpError(401, 'BAD_CREDENTIALS', 'Tài khoản không tồn tại hoặc đang bị khóa.');
    }
    await audit(pool, row.id, 'LOGIN_SSO_MOCK', 'user', row.id, null, null);
    res.json(await session(row));
  }),
);

authRouter.post(
  '/logout',
  authenticate,
  h(async (req, res) => {
    const user = req.user;
    await tx(async (c) => {
      await c.query('DELETE FROM revoked_tokens WHERE expires_at < now()');
      await c.query('INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT DO NOTHING', [
        user.jti,
        user.exp,
      ]);
      await audit(c, user.id, 'LOGOUT', 'user', user.id, null, null);
    });
    res.json({ ok: true });
  }),
);

// Chi tiết cho trang "Quyền của tôi": chỉ dữ liệu của chính người gọi.
async function accessDetail(u) {
  const [roles, delegators, logins] = await Promise.all([
    pool.query('SELECT code, name, read_all AS "readAll", write_all AS "writeAll" FROM roles WHERE code = ANY($1) ORDER BY code', [u.roles]),
    pool.query('SELECT id, full_name AS "fullName" FROM users WHERE id = ANY($1)', [u.delegations.map((d) => d.fromUserId)]),
    recentLogins(pool, u.id),
  ]);
  const name = Object.fromEntries(delegators.rows.map((x) => [x.id, x.fullName]));
  return {
    roleDetails: roles.rows,
    permissionDetails: PERMISSIONS.filter((p) => u.permissions.includes(p.code)).map(({ code, module, label }) => ({ code, module, label })),
    readAll: u.readAll,
    limits: u.limits,
    delegations: u.delegations.map((d) => ({ from: name[d.fromUserId] || '', role: d.role, divisions: d.divisions })),
    logins,
  };
}

authRouter.get(
  '/me',
  authenticate,
  h(async (req, res) => {
    const u = req.user;
    res.json({
      id: u.id, username: u.username, fullName: u.fullName, roles: u.roles, divisions: u.divisions, ...publicAccess(u),
      ...(req.query.detail ? await accessDetail(u) : {}),
    });
  }),
);

const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z
    .string()
    .min(8, 'Mật khẩu tối thiểu 8 ký tự.')
    .max(72)
    .refine((v) => /\p{L}/u.test(v) && /\d/.test(v), 'Mật khẩu cần có cả chữ và số.'),
});

// Đổi mật khẩu làm mọi token cũ mất hiệu lực; trả token mới cho phiên hiện tại.
authRouter.post(
  '/password',
  authenticate,
  h(async (req, res) => {
    const b = passwordSchema.parse(req.body);
    const id = req.user.id;
    const r = await pool.query(
      'SELECT password_hash, COALESCE(locked_until > now(), false) AS locked FROM users WHERE id = $1',
      [id],
    );
    const row = r.rows[0];
    if (row.locked || !(await bcrypt.compare(b.currentPassword, row.password_hash))) {
      if (!row.locked) await registerFailure(id);
      throw new HttpError(400, 'BAD_PASSWORD', 'Mật khẩu hiện tại không đúng hoặc tài khoản đang tạm khóa.');
    }
    if (b.newPassword === b.currentPassword) {
      throw new HttpError(400, 'SAME_PASSWORD', 'Mật khẩu mới phải khác mật khẩu hiện tại.');
    }
    const hash = await bcrypt.hash(b.newPassword, 10);
    const changedAt = new Date();
    await tx(async (c) => {
      await c.query(
        'UPDATE users SET password_hash = $2, password_changed_at = $3, failed_attempts = 0 WHERE id = $1',
        [id, hash, changedAt],
      );
      await audit(c, id, 'PASSWORD_CHANGE', 'user', id, null, null);
    });
    res.json({ token: signToken(id, changedAt) });
  }),
);

module.exports = { authRouter };
