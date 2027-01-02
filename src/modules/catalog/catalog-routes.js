const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { CONSULT_GROUPS, EXPENSE_TYPES, usableBy } = require('./codes');
const { registerMainItems } = require('./main-item-routes');
const { mainItems } = require('./main-items');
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
  budgetControl: z.boolean().optional(),
};
// Đơn vị quản lý mã chi phí: một Khối hoặc một Phòng ban, trống cả hai là dùng chung.
const ownerFields = {
  ownerGroup: z.string().trim().max(100).nullish(),
  ownerDivision: z.string().trim().max(30).nullish(),
};
const oneOwner = (b) => {
  if (b.ownerGroup && b.ownerDivision) throw new HttpError(400, 'TWO_OWNERS', 'Mỗi mã chỉ có một đơn vị quản lý.');
};

// Khối và cờ lập ngân sách của Phòng ban.
async function saveDivision(c, code, b) {
  if (b.groupName && !(await c.query('SELECT 1 FROM division_groups WHERE name = $1', [b.groupName])).rowCount) {
    throw new HttpError(400, 'BAD_GROUP', 'Khối này chưa được khai.');
  }
  if (b.groupName !== undefined) await c.query('UPDATE divisions SET group_name = $2 WHERE code = $1', [code, b.groupName || null]);
  if (b.budgetControl !== undefined) await c.query('UPDATE divisions SET budget_control = $2 WHERE code = $1', [code, b.budgetControl]);
}

const consultGroup = z.enum(CONSULT_GROUPS.map((g) => g.code)).nullish();

const createSchema = z.object({
  ...orgFields,
  ...ownerFields,
  consultGroup,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_.-]{0,29}$/, 'Mã gồm chữ, số, chấm, gạch ngang, gạch dưới, tối đa 30 ký tự.'),
  name: nameSchema,
  expenseType: z.enum(EXPENSE_TYPES).nullish(),
});
const updateSchema = z.object({ ...orgFields, ...ownerFields, consultGroup, name: nameSchema, active: z.boolean(), expenseType: z.enum(EXPENSE_TYPES).nullish() });

catalogRouter.get(
  '/',
  h(async (_req, res) => {
    const list = (table) => {
      let extra = table === 'cost_codes' ? ', expense_type AS "expenseType", budget_level AS "budgetLevel", consult_group AS "consultGroup", owner_group AS "ownerGroup", owner_division AS "ownerDivision"' : '';
      if (table === 'divisions') extra = ', group_name AS "groupName", budget_control AS "budgetControl"';
      return pool.query(`SELECT code, name, active${extra} FROM ${table} ORDER BY code`).then((r) => r.rows);
    };
    const [divisions, costCodes, costCenters, projects] = await Promise.all(
      ['divisions', 'cost_codes', 'cost_centers', 'projects'].map(list),
    );
    // Màn lập ngân sách lọc mã theo danh sách này; null là không giới hạn.
    const owned = costCodes.some((x) => x.ownerGroup || x.ownerDivision);
    for (const d of divisions) d.costCodes = owned ? usableBy(costCodes, d).map((x) => x.code) : null;
    const groups = (await pool.query('SELECT name FROM division_groups ORDER BY name')).rows.map((r) => r.name);
    const items = (await mainItems(pool)).map(({ name, active }) => ({ name, active }));
    res.json({ divisions, costCodes, costCenters, projects, groups, consultGroups: CONSULT_GROUPS, mainItems: items });
  }),
);

registerMainItems(catalogRouter);

// Giao hàng loạt: sau lệnh này đơn vị quản lý đúng các mã gửi lên, mã bỏ chọn trở thành dùng chung.
catalogRouter.put(
  '/owners',
  requirePermission('catalog.manage'),
  h(async (req, res) => {
    const b = z.object({ ...ownerFields, codes: z.array(z.string()).max(5000) }).parse(req.body);
    oneOwner(b);
    if (!b.ownerGroup && !b.ownerDivision) throw new HttpError(400, 'NO_OWNER', 'Chọn Khối hoặc Phòng ban.');
    const owner = [b.ownerGroup || null, b.ownerDivision || null];
    await tx(async (c) => {
      const unit = b.ownerGroup ? ['division_groups', 'name', b.ownerGroup] : ['divisions', 'code', b.ownerDivision];
      if (!(await c.query(`SELECT 1 FROM ${unit[0]} WHERE ${unit[1]} = $1`, [unit[2]])).rowCount) {
        throw new HttpError(400, 'BAD_OWNER', 'Đơn vị quản lý không tồn tại.');
      }
      await c.query(
        `UPDATE cost_codes SET owner_group = NULL, owner_division = NULL
         WHERE (owner_group = $1 OR owner_division = $2) AND NOT (code = ANY($3))`,
        [...owner, b.codes],
      );
      await c.query('UPDATE cost_codes SET owner_group = $1, owner_division = $2 WHERE code = ANY($3)', [...owner, b.codes]);
      await audit(c, req.user.id, 'CATALOG_UPDATE', 'cost_codes', unit[2], null, b);
    });
    res.json({ ok: true });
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
    oneOwner(b);
    await tx(async (c) => {
      const r = await c.query(`INSERT INTO ${table} (code, name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [b.code, b.name]);
      if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Mã ${b.code} đã tồn tại.`);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [b.code, b.expenseType]);
      }
      if (table === 'cost_codes' && b.consultGroup) {
        await c.query('UPDATE cost_codes SET consult_group = $2 WHERE code = $1', [b.code, b.consultGroup]);
      }
      if (table === 'cost_codes' && (b.ownerGroup || b.ownerDivision)) {
        await c.query('UPDATE cost_codes SET owner_group = $2, owner_division = $3 WHERE code = $1', [b.code, b.ownerGroup || null, b.ownerDivision || null]);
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
    oneOwner(b);
    await tx(async (c) => {
      const extra = table === 'cost_codes' ? ', expense_type AS "expenseType", consult_group AS "consultGroup", owner_group AS "ownerGroup", owner_division AS "ownerDivision"' : '';
      const old = await c.query(`SELECT name, active${extra} FROM ${table} WHERE code = $1 FOR UPDATE`, [req.params.code]);
      if (!old.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy mã.');
      await c.query(`UPDATE ${table} SET name = $2, active = $3 WHERE code = $1`, [req.params.code, b.name, b.active]);
      if (table === 'cost_codes' && b.expenseType) {
        await c.query('UPDATE cost_codes SET expense_type = $2 WHERE code = $1', [req.params.code, b.expenseType]);
      }
      if (table === 'cost_codes' && b.consultGroup !== undefined) {
        await c.query('UPDATE cost_codes SET consult_group = $2 WHERE code = $1', [req.params.code, b.consultGroup]);
      }
      if (table === 'cost_codes' && (b.ownerGroup !== undefined || b.ownerDivision !== undefined)) {
        await c.query('UPDATE cost_codes SET owner_group = $2, owner_division = $3 WHERE code = $1', [req.params.code, b.ownerGroup || null, b.ownerDivision || null]);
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
