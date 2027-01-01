const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission, isExternal } = require('../identity/index');
const { CONSULT_GROUPS, EXPENSE_TYPES } = require('./codes');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const catalogRouter = Router();
catalogRouter.use(authenticate);

const TABLES = {
  divisions: 'divisions',
  'cost-codes': 'cost_codes',
  'cost-centers': 'cost_centers',
  projects: 'projects',
};

function tableOf(kind) {
  if (!Object.prototype.hasOwnProperty.call(TABLES, kind)) {
    throw new HttpError(404, 'NOT_FOUND', 'Không có danh mục này.');
  }
  return TABLES[kind];
}

// Cơ cấu tổ chức chỉ tài khoản quản trị sửa; danh mục còn lại theo quyền catalog.manage.
const canEdit = (req, res, next) => requirePermission(req.params?.kind === 'divisions' ? 'org.manage' : 'catalog.manage')(req, res, next);

const nameSchema = z.string().trim().min(1).max(200);
const orgFields = {
  groupName: z.string().trim().max(100).nullish(),
  costCodes: z.array(z.string()).max(500).nullish(),
  budgetControl: z.boolean().optional(),
};

// Khối và danh sách mã chi phí của Phòng ban.
async function saveDivision(c, code, b) {
  if (b.groupName && !(await c.query('SELECT 1 FROM division_groups WHERE name = $1', [b.groupName])).rowCount) {
    throw new HttpError(400, 'BAD_GROUP', 'Khối này chưa được khai.');
  }
  if (b.groupName !== undefined) await c.query('UPDATE divisions SET group_name = $2 WHERE code = $1', [code, b.groupName || null]);
  if (b.budgetControl !== undefined) await c.query('UPDATE divisions SET budget_control = $2 WHERE code = $1', [code, b.budgetControl]);
  if (!b.costCodes) return;
  await c.query('DELETE FROM division_cost_codes WHERE division = $1', [code]);
  for (const cost of new Set(b.costCodes)) {
    await c.query('INSERT INTO division_cost_codes (division, cost_code) VALUES ($1,$2)', [code, cost]);
  }
}

const consultGroup = z.enum(CONSULT_GROUPS.map((g) => g.code)).nullish();

const createSchema = z.object({
  ...orgFields,
  consultGroup,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_.-]{0,29}$/, 'Mã gồm chữ, số, chấm, gạch ngang, gạch dưới, tối đa 30 ký tự.'),
  name: nameSchema,
  expenseType: z.enum(EXPENSE_TYPES).nullish(),
});
const updateSchema = z.object({ ...orgFields, consultGroup, name: nameSchema, active: z.boolean(), expenseType: z.enum(EXPENSE_TYPES).nullish() });

catalogRouter.get(
  '/',
  h(async (req, res) => {
    // Cơ cấu tổ chức và mã chi phí là dữ liệu nội bộ, tài khoản nhà cung cấp không đọc được.
    if (isExternal(req.user)) throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền xem danh mục nội bộ.');
    const list = (table) => {
      let extra = table === 'cost_codes' ? ', expense_type AS "expenseType", budget_level AS "budgetLevel", consult_group AS "consultGroup"' : '';
      if (table === 'divisions') {
        extra = `, group_name AS "groupName", budget_control AS "budgetControl",
          COALESCE((SELECT array_agg(cost_code ORDER BY cost_code) FROM division_cost_codes WHERE division = code), '{}') AS "costCodes"`;
      }
      return pool.query(`SELECT code, name, active${extra} FROM ${table} ORDER BY code`).then((r) => r.rows);
    };
    const [divisions, costCodes, costCenters, projects] = await Promise.all(
      ['divisions', 'cost_codes', 'cost_centers', 'projects'].map(list),
    );
    const groups = (await pool.query('SELECT name FROM division_groups ORDER BY name')).rows.map((r) => r.name);
    res.json({ divisions, costCodes, costCenters, projects, groups, consultGroups: CONSULT_GROUPS });
  }),
);

// Khai trước các route '/:kind' để 'groups' không bị hiểu là loại danh mục.
catalogRouter.post(
  '/groups',
  requirePermission('org.manage'),
  h(async (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(100) }).parse(req.body);
    await tx(async (c) => {
      const r = await c.query('INSERT INTO division_groups (name) VALUES ($1) ON CONFLICT DO NOTHING', [name]);
      if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Khối ${name} đã tồn tại.`);
      await audit(c, req.user.id, 'CATALOG_CREATE', 'division_groups', name, null, { name });
    });
    res.status(201).json({ name });
  }),
);

catalogRouter.delete(
  '/groups/:name',
  requirePermission('org.manage'),
  h(async (req, res) => {
    const { name } = req.params;
    await tx(async (c) => {
      if ((await c.query('SELECT 1 FROM divisions WHERE group_name = $1 LIMIT 1', [name])).rowCount) {
        throw new HttpError(409, 'IN_USE', 'Khối còn Phòng ban, hãy chuyển Phòng ban sang Khối khác trước.');
      }
      const r = await c.query('DELETE FROM division_groups WHERE name = $1', [name]);
      if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy Khối.');
      await audit(c, req.user.id, 'CATALOG_DELETE', 'division_groups', name, { name }, null);
    });
    res.json({ ok: true });
  }),
);

catalogRouter.post(
  '/:kind',
  canEdit,
  h(async (req, res) => {
    const table = tableOf(req.params.kind);
    const b = createSchema.parse(req.body);
    await tx(async (c) => {
      const r = await c.query(`INSERT INTO ${table} (code, name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [b.code, b.name]);
      if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Mã ${b.code} đã tồn tại.`);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [b.code, b.expenseType]);
      }
      if (table === 'cost_codes' && b.consultGroup) {
        await c.query('UPDATE cost_codes SET consult_group = $2 WHERE code = $1', [b.code, b.consultGroup]);
      }
      if (table === 'divisions') await saveDivision(c, b.code, b);
      await audit(c, req.user.id, 'CATALOG_CREATE', table, b.code, null, b);
    });
    res.status(201).json({ code: b.code });
  }),
);

catalogRouter.put(
  '/:kind/:code',
  canEdit,
  h(async (req, res) => {
    const table = tableOf(req.params.kind);
    const b = updateSchema.parse(req.body);
    await tx(async (c) => {
      const extra = table === 'cost_codes' ? ', expense_type AS "expenseType", consult_group AS "consultGroup"' : '';
      const old = await c.query(`SELECT name, active${extra} FROM ${table} WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!old.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mã.');
      await c.query(`UPDATE ${table} SET name = $2, active = $3 WHERE code = $1`, [req.params.code, b.name, b.active]);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [req.params.code, b.expenseType]);
      }
      if (table === 'cost_codes' && b.consultGroup !== undefined) {
        await c.query('UPDATE cost_codes SET consult_group = $2 WHERE code = $1', [req.params.code, b.consultGroup]);
      }
      if (table === 'divisions') await saveDivision(c, req.params.code, b);
      await audit(c, req.user.id, 'CATALOG_UPDATE', table, req.params.code, old.rows[0], b);
    });
    res.json({ ok: true });
  }),
);

catalogRouter.delete(
  '/:kind/:code',
  canEdit,
  h(async (req, res) => {
    const table = tableOf(req.params.kind);
    try {
      await tx(async (c) => {
        const r = await c.query(`DELETE FROM ${table} WHERE code = $1 RETURNING code, name`, [req.params.code]);
        if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mã.');
        await audit(c, req.user.id, 'CATALOG_DELETE', table, req.params.code, r.rows[0], null);
      });
    } catch (e) {
      if (e.code === '23503') throw new HttpError(409, 'IN_USE', 'Mã đã được sử dụng, chỉ có thể ngừng dùng.');
      throw e;
    }
    res.json({ ok: true });
  }),
);

module.exports = { catalogRouter };
