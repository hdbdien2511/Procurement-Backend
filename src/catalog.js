const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('./audit');
const { authenticate, requirePermission } = require('./auth/middleware');
const { EXPENSE_TYPES } = require('./budget/validate');
const { pool, tx } = require('./db');
const { h, HttpError } = require('./http');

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

const nameSchema = z.string().trim().min(1).max(200);
const createSchema = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,29}$/, 'Mã gồm chữ, số, gạch ngang, gạch dưới, tối đa 30 ký tự.'),
  name: nameSchema,
  expenseType: z.enum(EXPENSE_TYPES).nullish(),
});
const updateSchema = z.object({ name: nameSchema, active: z.boolean(), expenseType: z.enum(EXPENSE_TYPES).nullish() });

catalogRouter.get(
  '/',
  h(async (_req, res) => {
    const list = (table) => {
      const extra = table === 'cost_codes' ? ', expense_type AS "expenseType"' : '';
      return pool.query(`SELECT code, name, active${extra} FROM ${table} ORDER BY code`).then((r) => r.rows);
    };
    const [divisions, costCodes, costCenters, projects] = await Promise.all(
      ['divisions', 'cost_codes', 'cost_centers', 'projects'].map(list),
    );
    res.json({ divisions, costCodes, costCenters, projects });
  }),
);

catalogRouter.post(
  '/:kind',
  requirePermission('catalog.manage'),
  h(async (req, res) => {
    const table = tableOf(req.params.kind);
    const b = createSchema.parse(req.body);
    await tx(async (c) => {
      const r = await c.query(`INSERT INTO ${table} (code, name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [b.code, b.name]);
      if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Mã ${b.code} đã tồn tại.`);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [b.code, b.expenseType]);
      }
      await audit(c, req.user.id, 'CATALOG_CREATE', table, b.code, null, b);
    });
    res.status(201).json({ code: b.code });
  }),
);

catalogRouter.put(
  '/:kind/:code',
  requirePermission('catalog.manage'),
  h(async (req, res) => {
    const table = tableOf(req.params.kind);
    const b = updateSchema.parse(req.body);
    await tx(async (c) => {
      const extra = table === 'cost_codes' ? ', expense_type AS "expenseType"' : '';
      const old = await c.query(`SELECT name, active${extra} FROM ${table} WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!old.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mã.');
      await c.query(`UPDATE ${table} SET name = $2, active = $3 WHERE code = $1`, [req.params.code, b.name, b.active]);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [req.params.code, b.expenseType]);
      }
      await audit(c, req.user.id, 'CATALOG_UPDATE', table, req.params.code, old.rows[0], b);
    });
    res.json({ ok: true });
  }),
);

catalogRouter.delete(
  '/:kind/:code',
  requirePermission('catalog.manage'),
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
