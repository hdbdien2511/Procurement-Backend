// Cổng D: tài khoản và cấu hình luồng duyệt. Chỉ SYSTEM_ADMIN, không đụng số liệu nghiệp vụ.
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { audit } = require('../audit');
const { authenticate, requireRole } = require('../auth/middleware');
const { pool, tx } = require('../db');
const { h, HttpError } = require('../http');
const { APPROVER_ROLES, validateSteps } = require('../workflow/engine');
const { getSteps } = require('../workflow/store');

const adminRouter = Router();
adminRouter.use(authenticate, requireRole('SYSTEM_ADMIN'));

const BUSINESS_APPROVERS = new Set(Object.values(APPROVER_ROLES).flat());

// Giới hạn cứng: tài khoản quản trị không được kiêm vai trò duyệt nghiệp vụ.
function assertRoles(roles) {
  if (roles.includes('SYSTEM_ADMIN') && roles.some((r) => BUSINESS_APPROVERS.has(r))) {
    throw new HttpError(400, 'ADMIN_APPROVER', 'SYSTEM_ADMIN không được kiêm vai trò phê duyệt nghiệp vụ.');
  }
}

const password = z
  .string()
  .min(8, 'Mật khẩu tối thiểu 8 ký tự.')
  .max(72)
  .refine((v) => /\p{L}/u.test(v) && /\d/.test(v), 'Mật khẩu cần có cả chữ và số.');

const profile = z.object({
  fullName: z.string().trim().min(1).max(200),
  roles: z.array(z.string()).min(1, 'Cần ít nhất một vai trò.'),
  divisions: z.array(z.string()),
  active: z.boolean(),
});

const SELECT_USERS = `SELECT u.id, u.username, u.full_name AS "fullName", u.active,
    COALESCE(u.locked_until > now(), false) AS locked,
    COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
    COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
  FROM users u`;

async function setAccess(c, userId, roles, divisions) {
  await c.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
  await c.query('DELETE FROM user_scopes WHERE user_id = $1', [userId]);
  for (const r of new Set(roles)) await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [userId, r]);
  for (const d of new Set(divisions)) await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2)', [userId, d]);
}

adminRouter.get(
  '/users',
  h(async (_req, res) => {
    const [users, roles, divisions] = await Promise.all([
      pool.query(`${SELECT_USERS} ORDER BY u.username`),
      pool.query('SELECT code, name FROM roles ORDER BY code'),
      pool.query('SELECT code, name FROM divisions WHERE active ORDER BY code'),
    ]);
    res.json({ users: users.rows, roles: roles.rows, divisions: divisions.rows });
  }),
);

adminRouter.post(
  '/users',
  h(async (req, res) => {
    const b = profile
      .extend({ username: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,50}$/, 'Tên đăng nhập 3-50 ký tự, không dấu.'), password })
      .parse(req.body);
    assertRoles(b.roles);
    const hash = await bcrypt.hash(b.password, 10);
    const id = await tx(async (c) => {
      const dup = await c.query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [b.username]);
      if (dup.rowCount) throw new HttpError(409, 'DUPLICATE', 'Tên đăng nhập đã tồn tại.');
      const r = await c.query(
        'INSERT INTO users (username, password_hash, full_name, active) VALUES ($1,$2,$3,$4) RETURNING id',
        [b.username, hash, b.fullName, b.active],
      );
      await setAccess(c, r.rows[0].id, b.roles, b.divisions);
      const { password: _omit, ...safe } = b;
      await audit(c, req.user.id, 'USER_CREATE', 'user', r.rows[0].id, null, safe);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

adminRouter.put(
  '/users/:id',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = profile.parse(req.body);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự đổi quyền của chính mình.');
    assertRoles(b.roles);
    await tx(async (c) => {
      const before = (await c.query(`${SELECT_USERS} WHERE u.id = $1`, [id])).rows[0];
      if (!before) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản.');
      await c.query('UPDATE users SET full_name = $2, active = $3 WHERE id = $1', [id, b.fullName, b.active]);
      await setAccess(c, id, b.roles, b.divisions);
      await audit(c, req.user.id, 'USER_UPDATE', 'user', id, before, b);
    });
    res.json({ ok: true });
  }),
);

// Đặt lại mật khẩu đồng thời mở khóa và làm mất hiệu lực phiên cũ.
adminRouter.post(
  '/users/:id/password',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = z.object({ password }).parse(req.body);
    const hash = await bcrypt.hash(b.password, 10);
    await tx(async (c) => {
      const r = await c.query(
        `UPDATE users SET password_hash = $2, password_changed_at = $3, failed_attempts = 0, locked_until = NULL
         WHERE id = $1`,
        [id, hash, new Date()],
      );
      if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản.');
      await audit(c, req.user.id, 'USER_PASSWORD_RESET', 'user', id, null, null);
    });
    res.json({ ok: true });
  }),
);

// Chỉ xóa được tài khoản chưa phát sinh dữ liệu; còn lại phải khóa để giữ truy vết.
adminRouter.delete(
  '/users/:id',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự xóa tài khoản của mình.');
    const inUse = new HttpError(409, 'IN_USE', 'Tài khoản đã phát sinh dữ liệu, chỉ có thể khóa.');
    try {
      await tx(async (c) => {
        if ((await c.query('SELECT 1 FROM audit_log WHERE actor_id = $1 LIMIT 1', [id])).rowCount) throw inUse;
        const r = await c.query('DELETE FROM users WHERE id = $1 RETURNING username', [id]);
        if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản.');
        await audit(c, req.user.id, 'USER_DELETE', 'user', id, r.rows[0], null);
      });
    } catch (e) {
      if (e.code === '23503') throw inUse;
      throw e;
    }
    res.json({ ok: true });
  }),
);

adminRouter.get(
  '/workflows',
  h(async (_req, res) => {
    const items = [];
    for (const [type, roles] of Object.entries(APPROVER_ROLES)) {
      items.push({ type, roles, steps: await getSteps(pool, type) });
    }
    res.json(items);
  }),
);

adminRouter.put(
  '/workflows/:type',
  h(async (req, res) => {
    const { type } = req.params;
    const b = z
      .object({
        steps: z.array(
          z.object({ id: z.string(), name: z.string().trim(), role: z.string(), minAmount: z.number().nullable() }),
        ),
      })
      .parse(req.body);
    const error = validateSteps(type, b.steps);
    if (error) throw new HttpError(400, 'BAD_WORKFLOW', error);
    await tx(async (c) => {
      const before = await getSteps(c, type);
      await c.query(
        `INSERT INTO workflows (entity_type, steps, updated_by) VALUES ($1,$2,$3)
         ON CONFLICT (entity_type) DO UPDATE SET steps = $2, updated_by = $3, updated_at = now()`,
        [type, JSON.stringify(b.steps), req.user.id],
      );
      await audit(c, req.user.id, 'WORKFLOW_UPDATE', 'workflow', type, before, b.steps);
    });
    res.json({ ok: true });
  }),
);

module.exports = { adminRouter };
