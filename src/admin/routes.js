// Cổng D: tài khoản (SUPER_ADMIN), phân quyền và luồng duyệt (ADMIN). Không đụng số liệu nghiệp vụ.
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { audit } = require('../audit');
const { authenticate, requirePermission } = require('../auth/middleware');
const { ADMIN, APPROVE_TYPES, SUPER_ADMIN, isSystemRole } = require('../auth/permissions');
const { pool, tx } = require('../db');
const { h, HttpError } = require('../http');
const { STEP_KINDS, validateSteps } = require('../workflow/engine');
const { approverRoles, getSteps } = require('../workflow/store');

const adminRouter = Router();
adminRouter.use(authenticate);

const password = z
  .string()
  .min(8, 'Mật khẩu tối thiểu 8 ký tự.')
  .max(72)
  .refine((v) => /\p{L}/u.test(v) && /\d/.test(v), 'Mật khẩu cần có cả chữ và số.');

const account = z.object({
  department: z.string().max(30).nullish(),
  employeeCode: z.string().trim().max(30).nullish(),
  fullName: z.string().trim().min(1).max(200),
  active: z.boolean(),
  systemRole: z.enum([SUPER_ADMIN, ADMIN]).nullable(),
});

const access = z.object({ roles: z.array(z.string()), divisions: z.array(z.string()) });

const SELECT_USERS = `SELECT u.id, u.username, u.full_name AS "fullName", u.active,
    u.department, u.employee_code AS "employeeCode",
    (SELECT group_name FROM divisions WHERE code = u.department) AS "groupName",
    COALESCE(u.locked_until > now(), false) AS locked,
    COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles,
    COALESCE((SELECT array_agg(division) FROM user_scopes WHERE user_id = u.id), '{}') AS divisions
  FROM users u`;

// Nhập tay; sau này API nhân sự ghi vào cùng hai cột này, khớp theo mã nhân viên.
async function saveOrg(c, id, b) {
  const code = b.employeeCode || null;
  if (code && (await c.query('SELECT 1 FROM users WHERE lower(employee_code) = lower($1) AND id <> $2', [code, id])).rowCount) {
    throw new HttpError(409, 'DUPLICATE', 'Mã nhân viên đã thuộc tài khoản khác.');
  }
  await c.query('UPDATE users SET department = $2, employee_code = $3 WHERE id = $1', [id, b.department || null, code]);
}

async function findUser(c, id) {
  const user = (await c.query(`${SELECT_USERS} WHERE u.id = $1`, [id])).rows[0];
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản.');
  return user;
}

// Vai trò hệ thống không kiêm vai trò nghiệp vụ; SUPER_ADMIN không được tự gỡ quyền nghiệp vụ của người khác.
async function setSystemRole(c, user, systemRole) {
  const business = user.roles.filter((r) => !isSystemRole(r));
  if (systemRole && business.length) {
    throw new HttpError(409, 'HAS_BUSINESS_ROLE', 'Tài khoản đang có vai trò nghiệp vụ, ADMIN phải gỡ trước.');
  }
  await c.query('DELETE FROM user_roles WHERE user_id = $1 AND role_code = ANY($2)', [user.id, [SUPER_ADMIN, ADMIN]]);
  if (systemRole) {
    await c.query('DELETE FROM user_scopes WHERE user_id = $1', [user.id]);
    await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [user.id, systemRole]);
  }
}

async function assertSuperAdminLeft(c) {
  const r = await c.query(
    'SELECT 1 FROM users u JOIN user_roles ur ON ur.user_id = u.id WHERE u.active AND ur.role_code = $1 LIMIT 1',
    [SUPER_ADMIN],
  );
  if (!r.rowCount) throw new HttpError(409, 'LAST_SUPER_ADMIN', 'Phải còn ít nhất một SUPER_ADMIN đang hoạt động.');
}

// Vai trò nào lập (L), kiểm soát (KS), phê duyệt (PD), theo quyền và luồng đang cấu hình.
async function roleDuties(c) {
  const duties = {};
  const add = (role, duty) => (duties[role] ||= new Set()).add(duty);
  const makers = await c.query(
    "SELECT DISTINCT role_code FROM role_permissions WHERE permission_code = ANY($1)",
    [['budget_plan.edit', 'budget_adjustment.create', 'supplier.create', 'supplier_eval.manage']],
  );
  for (const r of makers.rows) add(r.role_code, 'L');
  for (const type of APPROVE_TYPES) {
    for (const s of await getSteps(c, type)) add(s.role, s.kind === 'APPROVE' ? 'PD' : 'KS');
  }
  return Object.fromEntries(Object.entries(duties).map(([role, set]) => [role, [...set]]));
}

adminRouter.get(
  '/users',
  requirePermission('user.manage', 'access.assign'),
  h(async (_req, res) => {
    const [users, roles, divisions] = await Promise.all([
      pool.query(`${SELECT_USERS} ORDER BY u.username`),
      pool.query('SELECT code, name, is_system AS "isSystem", active FROM roles ORDER BY code'),
      pool.query('SELECT code, name, group_name AS "groupName" FROM divisions WHERE active ORDER BY code'),
    ]);
    res.json({ users: users.rows, roles: roles.rows, divisions: divisions.rows, duties: await roleDuties(pool) });
  }),
);

// Tài khoản mới chưa có quyền nghiệp vụ, ADMIN gán sau.
adminRouter.post(
  '/users',
  requirePermission('user.manage'),
  h(async (req, res) => {
    const b = account
      .extend({ username: z.string().trim().regex(/^[a-zA-Z0-9._-]{3,50}$/, 'Tên đăng nhập 3-50 ký tự, không dấu.'), password })
      .parse(req.body);
    const hash = await bcrypt.hash(b.password, 10);
    const id = await tx(async (c) => {
      const dup = await c.query('SELECT 1 FROM users WHERE lower(username) = lower($1)', [b.username]);
      if (dup.rowCount) throw new HttpError(409, 'DUPLICATE', 'Tên đăng nhập đã tồn tại.');
      const r = await c.query(
        'INSERT INTO users (username, password_hash, full_name, active) VALUES ($1,$2,$3,$4) RETURNING id',
        [b.username, hash, b.fullName, b.active],
      );
      await setSystemRole(c, { id: r.rows[0].id, roles: [] }, b.systemRole);
      await saveOrg(c, r.rows[0].id, b);
      const { password: _omit, ...safe } = b;
      await audit(c, req.user.id, 'USER_CREATE', 'user', r.rows[0].id, null, safe);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

adminRouter.put(
  '/users/:id',
  requirePermission('user.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = account.parse(req.body);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự đổi quyền của chính mình.');
    await tx(async (c) => {
      const before = await findUser(c, id);
      await c.query('UPDATE users SET full_name = $2, active = $3 WHERE id = $1', [id, b.fullName, b.active]);
      await setSystemRole(c, before, b.systemRole);
      await saveOrg(c, id, b);
      await assertSuperAdminLeft(c);
      await audit(c, req.user.id, 'USER_UPDATE', 'user', id, before, b);
    });
    res.json({ ok: true });
  }),
);

adminRouter.put(
  '/users/:id/access',
  requirePermission('access.assign'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = access.parse(req.body);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự đổi quyền của chính mình.');
    if (b.roles.some(isSystemRole)) throw new HttpError(403, 'SYSTEM_ROLE', 'Chỉ SUPER_ADMIN chỉ định vai trò hệ thống.');
    await tx(async (c) => {
      const before = await findUser(c, id);
      if (before.roles.some(isSystemRole)) {
        throw new HttpError(403, 'SYSTEM_ACCOUNT', 'Tài khoản quản trị không nhận vai trò nghiệp vụ.');
      }
      await c.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
      await c.query('DELETE FROM user_scopes WHERE user_id = $1', [id]);
      for (const r of new Set(b.roles)) await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [id, r]);
      for (const d of new Set(b.divisions)) await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2)', [id, d]);
      await audit(c, req.user.id, 'USER_ACCESS_UPDATE', 'user_access', id, { roles: before.roles, divisions: before.divisions }, b);
    });
    res.json({ ok: true });
  }),
);

// Đặt lại mật khẩu đồng thời mở khóa và làm mất hiệu lực phiên cũ.
adminRouter.post(
  '/users/:id/password',
  requirePermission('user.manage'),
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
  requirePermission('user.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự xóa tài khoản của mình.');
    const inUse = new HttpError(409, 'IN_USE', 'Tài khoản đã phát sinh dữ liệu, chỉ có thể khóa.');
    try {
      await tx(async (c) => {
        if ((await c.query('SELECT 1 FROM audit_log WHERE actor_id = $1 LIMIT 1', [id])).rowCount) throw inUse;
        const r = await c.query('DELETE FROM users WHERE id = $1 RETURNING username', [id]);
        if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tài khoản.');
        await assertSuperAdminLeft(c);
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
  requirePermission('workflow.configure'),
  h(async (_req, res) => {
    const items = [];
    for (const type of APPROVE_TYPES) {
      const roles = await approverRoles(pool, type);
      items.push({
        type,
        roles: roles.map((r) => r.code),
        roleNames: Object.fromEntries(roles.map((r) => [r.code, r.name])),
        steps: await getSteps(pool, type),
      });
    }
    res.json(items);
  }),
);

adminRouter.put(
  '/workflows/:type',
  requirePermission('workflow.configure'),
  h(async (req, res) => {
    const { type } = req.params;
    const b = z
      .object({
        steps: z.array(
          z.object({
            id: z.string(), name: z.string().trim(), role: z.string(), kind: z.enum(STEP_KINDS), minAmount: z.number().nullable(),
          }),
        ),
      })
      .parse(req.body);
    const allowed = APPROVE_TYPES.includes(type) ? (await approverRoles(pool, type)).map((r) => r.code) : [];
    const error = validateSteps(type, b.steps, allowed);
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
