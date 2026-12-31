// Vai trò, quyền và hạn mức. Chỉ ADMIN. Vai trò hệ thống không sửa được.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('./middleware');
const { APPROVE_TYPES, PERMISSIONS, SYSTEM_ROLES, isSystemRole, validateGrant } = require('./permissions');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { usesRole } = require('../workflow/index');

const rolesRouter = Router();
rolesRouter.use(authenticate, requirePermission('role.manage'));

const roleSchema = z.object({
  name: z.string().trim().min(1).max(100),
  active: z.boolean(),
  readAll: z.boolean(),
  writeAll: z.boolean(),
  permissions: z.array(z.string()),
  // {budget_plan: 100000000}; loại không có mặt nghĩa là không giới hạn.
  limits: z.record(z.enum(['budget_plan', 'budget_adjustment', 'supplier']), z.number().min(0).max(1e15)),
});

const SELECT_ROLES = `SELECT r.code, r.name, r.is_system AS "isSystem", r.active, r.read_all AS "readAll", r.write_all AS "writeAll",
    COALESCE((SELECT array_agg(permission_code) FROM role_permissions WHERE role_code = r.code), '{}') AS permissions,
    COALESCE((SELECT json_object_agg(entity_type, max_amount::float8) FROM approval_limits WHERE role_code = r.code), '{}'::json) AS limits,
    (SELECT count(*)::int FROM user_roles WHERE role_code = r.code) AS "userCount"
  FROM roles r`;

const withSystem = (r) => (isSystemRole(r.code) ? { ...r, permissions: SYSTEM_ROLES[r.code].permissions } : r);

function assertEditable(req, code) {
  if (isSystemRole(code)) throw new HttpError(403, 'SYSTEM_ROLE', 'Không sửa được vai trò hệ thống.');
  if (req.user.roles.includes(code)) throw new HttpError(403, 'SELF_EDIT', 'Không được đổi vai trò mình đang giữ.');
}

function assertValid(b) {
  const error = validateGrant(b.permissions);
  if (error) throw new HttpError(400, 'BAD_PERMISSION', error);
  for (const type of Object.keys(b.limits)) {
    if (!b.permissions.includes(`${type}.approve`)) throw new HttpError(400, 'BAD_LIMIT', `Hạn mức ${type} cần kèm quyền duyệt.`);
  }
}

// Luồng nào dùng quyền duyệt nào.
const FLOW_PERMS = [...APPROVE_TYPES.map((t) => [t, t]), ...['to_trinh', 'hop_dong', 'phu_luc'].map((t) => [t, 'review_case'])];

// Không cho bỏ quyền duyệt của vai trò đang nằm trong một luồng phê duyệt.
async function assertNotInWorkflow(c, code, permissions) {
  for (const [type, perm] of FLOW_PERMS) {
    if (permissions.includes(`${perm}.approve`)) continue;
    if (await usesRole(c, type, code)) {
      throw new HttpError(409, 'ROLE_IN_WORKFLOW', `Vai trò đang nằm trong luồng duyệt ${type}, hãy sửa luồng trước.`);
    }
  }
}

async function saveGrants(c, code, b) {
  await c.query('DELETE FROM role_permissions WHERE role_code = $1', [code]);
  await c.query('DELETE FROM approval_limits WHERE role_code = $1', [code]);
  for (const p of new Set(b.permissions)) {
    await c.query('INSERT INTO role_permissions (role_code, permission_code) VALUES ($1,$2)', [code, p]);
  }
  for (const [type, max] of Object.entries(b.limits)) {
    await c.query('INSERT INTO approval_limits (role_code, entity_type, max_amount) VALUES ($1,$2,$3)', [code, type, max]);
  }
}

rolesRouter.get(
  '/',
  h(async (_req, res) => {
    const r = await pool.query(`${SELECT_ROLES} ORDER BY r.is_system DESC, r.code`);
    const held = await pool.query(
      `SELECT ur.role_code AS role, u.id, u.full_name AS "fullName", u.username, u.department, u.active
         FROM user_roles ur JOIN users u ON u.id = ur.user_id ORDER BY u.full_name`,
    );
    const holders = new Map();
    for (const { role, ...person } of held.rows) holders.set(role, [...(holders.get(role) || []), person]);
    res.json({ roles: r.rows.map((role) => ({ ...withSystem(role), holders: holders.get(role.code) || [] })), permissions: PERMISSIONS });
  }),
);

rolesRouter.post(
  '/',
  h(async (req, res) => {
    const b = roleSchema
      .extend({ code: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{2,29}$/, 'Mã gồm 3-30 ký tự: chữ, số, gạch dưới.') })
      .parse(req.body);
    assertValid(b);
    await tx(async (c) => {
      const r = await c.query(
        'INSERT INTO roles (code, name, active, read_all, write_all) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
        [b.code, b.name, b.active, b.readAll, b.writeAll],
      );
      if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Mã ${b.code} đã tồn tại.`);
      await saveGrants(c, b.code, b);
      await audit(c, req.user.id, 'ROLE_CREATE', 'role', b.code, null, b);
    });
    res.status(201).json({ code: b.code });
  }),
);

rolesRouter.put(
  '/:code',
  h(async (req, res) => {
    const { code } = req.params;
    assertEditable(req, code);
    const b = roleSchema.parse(req.body);
    assertValid(b);
    await tx(async (c) => {
      const before = (await c.query(`${SELECT_ROLES} WHERE r.code = $1`, [code])).rows[0];
      if (!before) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy vai trò.');
      await assertNotInWorkflow(c, code, b.active ? b.permissions : []);
      await c.query('UPDATE roles SET name = $2, active = $3, read_all = $4, write_all = $5 WHERE code = $1', [
        code, b.name, b.active, b.readAll, b.writeAll,
      ]);
      await saveGrants(c, code, b);
      await audit(c, req.user.id, 'ROLE_UPDATE', 'role', code, before, b);
    });
    res.json({ ok: true });
  }),
);

rolesRouter.delete(
  '/:code',
  h(async (req, res) => {
    const { code } = req.params;
    assertEditable(req, code);
    try {
      await tx(async (c) => {
        await assertNotInWorkflow(c, code, []);
        const r = await c.query('DELETE FROM roles WHERE code = $1 RETURNING code, name', [code]);
        if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy vai trò.');
        await audit(c, req.user.id, 'ROLE_DELETE', 'role', code, r.rows[0], null);
      });
    } catch (e) {
      if (e.code === '23503') throw new HttpError(409, 'IN_USE', 'Vai trò đang được gán hoặc đã ủy quyền, chỉ có thể ngừng dùng.');
      throw e;
    }
    res.json({ ok: true });
  }),
);

module.exports = { rolesRouter };
