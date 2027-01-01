// Cổng D: tài khoản (SUPER_ADMIN), phân quyền và luồng duyệt (ADMIN). Không đụng số liệu nghiệp vụ.
const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { audit, hasActivity } = require('../audit/index');
const { authenticate, requirePermission } = require('./middleware');
const { ADMIN, APPROVE_TYPES, PERMISSIONS, SUPER_ADMIN, isSystemRole } = require('./permissions');
const { roleCodesWith } = require('./directory');
const { roleConflicts } = require('./role-conflicts');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { getSteps } = require('../workflow/index');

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
  // Không gửi thì giữ nguyên; chuỗi rỗng hoặc null thì xóa.
  email: z.union([z.string().trim().max(200).email('Email không hợp lệ.'), z.literal('')]).nullish(),
});

const access = z.object({ roles: z.array(z.string()), divisions: z.array(z.string()) });

const SELECT_USERS = `SELECT u.id, u.username, u.full_name AS "fullName", u.active,
    u.department, u.employee_code AS "employeeCode", u.email,
    (SELECT group_name FROM public_divisions WHERE code = u.department) AS "groupName",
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

async function saveEmail(c, id, email) {
  if (email === undefined) return;
  if (email && (await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND id <> $2', [email, id])).rowCount) {
    throw new HttpError(409, 'DUPLICATE', 'Email đã thuộc tài khoản khác.');
  }
  await c.query('UPDATE users SET email = $2 WHERE id = $1', [id, email || null]);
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
  const makers = await roleCodesWith(c, ['budget_plan.edit', 'budget_adjustment.create', 'supplier.create', 'supplier_eval.manage']);
  for (const role of makers) add(role, 'L');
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
      pool.query(
        `SELECT code, name, is_system AS "isSystem", active, read_all AS "readAll", write_all AS "writeAll",
                COALESCE((SELECT array_agg(permission_code) FROM role_permissions WHERE role_code = roles.code), '{}') AS permissions
         FROM roles ORDER BY code`,
      ),
      pool.query('SELECT code, name, group_name AS "groupName" FROM public_divisions WHERE active ORDER BY code'),
    ]);
    res.json({
      users: users.rows, roles: roles.rows, divisions: divisions.rows, duties: await roleDuties(pool),
      permissions: PERMISSIONS.map(({ code, module, label }) => ({ code, module, label })),
    });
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
      await saveEmail(c, r.rows[0].id, b.email);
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
      await saveEmail(c, id, b.email);
      await assertSuperAdminLeft(c);
      await audit(c, req.user.id, 'USER_UPDATE', 'user', id, before, b);
    });
    res.json({ ok: true });
  }),
);

async function conflictsOf(c, userId) {
  const r = await c.query(
    `SELECT ur.role_code AS code, COALESCE(array_agg(rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
     FROM user_roles ur JOIN roles r ON r.code = ur.role_code AND r.active
     LEFT JOIN role_permissions rp ON rp.role_code = ur.role_code WHERE ur.user_id = $1 GROUP BY ur.role_code`,
    [userId],
  );
  return roleConflicts(r.rows);
}

// Vai trò ngừng dùng không gán mới được; vai trò đã giữ từ trước thì để nguyên cho tới khi bỏ.
async function assertActiveRoles(c, codes) {
  if (!codes.length) return;
  const r = await c.query('SELECT code FROM roles WHERE active AND code = ANY($1)', [codes]);
  const bad = codes.filter((code) => !r.rows.some((x) => x.code === code));
  if (bad.length) throw new HttpError(409, 'ROLE_INACTIVE', `Vai trò không tồn tại hoặc đã ngừng dùng: ${bad.join(', ')}.`);
}

adminRouter.put(
  '/users/:id/access',
  requirePermission('access.assign'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = access.parse(req.body);
    if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự đổi quyền của chính mình.');
    if (b.roles.some(isSystemRole)) throw new HttpError(403, 'SYSTEM_ROLE', 'Chỉ SUPER_ADMIN chỉ định vai trò hệ thống.');
    const warnings = await tx(async (c) => {
      const before = await findUser(c, id);
      if (before.roles.some(isSystemRole)) {
        throw new HttpError(403, 'SYSTEM_ACCOUNT', 'Tài khoản quản trị không nhận vai trò nghiệp vụ.');
      }
      await assertActiveRoles(c, [...new Set(b.roles)].filter((r) => !before.roles.includes(r)));
      await c.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
      await c.query('DELETE FROM user_scopes WHERE user_id = $1', [id]);
      for (const r of new Set(b.roles)) await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2)', [id, r]);
      for (const d of new Set(b.divisions)) await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2)', [id, d]);
      await audit(c, req.user.id, 'USER_ACCESS_UPDATE', 'user_access', id, { roles: before.roles, divisions: before.divisions }, b);
      return conflictsOf(c, id);
    });
    res.json({ ok: true, warnings });
  }),
);

// Thêm hoặc bỏ một vai trò của một người (màn Vai trò). Cùng quy tắc với gán quyền ở màn Người dùng.
async function changeRole(req, add) {
  const id = z.coerce.number().int().parse(req.params.id);
  const { code } = req.params;
  if (id === req.user.id) throw new HttpError(403, 'SELF_EDIT', 'Không được tự đổi quyền của chính mình.');
  if (isSystemRole(code)) throw new HttpError(403, 'SYSTEM_ROLE', 'Chỉ SUPER_ADMIN chỉ định vai trò hệ thống.');
  // Phạm vi Phòng ban chỉ thêm, không bỏ: phạm vi dùng chung cho mọi vai trò của người đó.
  const divisions = add ? z.array(z.string()).default([]).parse(req.body?.divisions) : [];
  return tx(async (c) => {
    const before = await findUser(c, id);
    if (before.roles.some(isSystemRole)) {
      throw new HttpError(403, 'SYSTEM_ACCOUNT', 'Tài khoản quản trị không nhận vai trò nghiệp vụ.');
    }
    if (add) {
      const role = await c.query('SELECT 1 FROM roles WHERE code = $1 AND active', [code]);
      if (!role.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy vai trò đang dùng.');
      await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, code]);
      for (const d of new Set(divisions)) {
        await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, d]);
      }
    } else {
      await c.query('DELETE FROM user_roles WHERE user_id = $1 AND role_code = $2', [id, code]);
    }
    const after = await findUser(c, id);
    await audit(c, req.user.id, 'USER_ACCESS_UPDATE', 'user_access', id,
      { roles: before.roles, divisions: before.divisions }, { roles: after.roles, divisions: after.divisions });
    return add ? conflictsOf(c, id) : [];
  });
}

adminRouter.put(
  '/users/:id/roles/:code',
  requirePermission('access.assign'),
  h(async (req, res) => {
    res.json({ ok: true, warnings: await changeRole(req, true) });
  }),
);

adminRouter.delete(
  '/users/:id/roles/:code',
  requirePermission('access.assign'),
  h(async (req, res) => {
    await changeRole(req, false);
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
        if (await hasActivity(c, id)) throw inUse;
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

module.exports = { adminRouter };
