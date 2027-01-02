const { z } = require('zod');
const { audit } = require('../audit/index');
const { requirePermission } = require('../identity/index');
const { cleanName, MAX_NAME, planImport } = require('./main-item-rules');
const { mainItemRenamed, mainItems, setMainItem } = require('./main-items');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const idOf = (value) => z.coerce.number().int().positive().parse(value);
const nameSchema = z.string().max(1000).transform(cleanName).pipe(z.string().min(1).max(MAX_NAME));
const manage = requirePermission('catalog.manage');

// Chặn trùng tên không phân biệt hoa thường; khóa bảng để hai người không thêm cùng lúc.
async function assertFreeName(c, name, id = 0) {
  await c.query('LOCK TABLE main_items IN SHARE ROW EXCLUSIVE MODE');
  if ((await c.query('SELECT 1 FROM main_items WHERE lower(name) = lower($1) AND id <> $2', [name, id])).rowCount) {
    throw new HttpError(409, 'DUPLICATE', `Main Item ${name} đã tồn tại.`);
  }
}

async function insertItem(c, userId, name) {
  const r = await c.query(
    'INSERT INTO main_items (name, sort_order) VALUES ($1, (SELECT COALESCE(max(sort_order), 0) + 1 FROM main_items)) RETURNING id',
    [name],
  );
  await audit(c, userId, 'CATALOG_CREATE', 'main_items', r.rows[0].id, null, { name });
  return r.rows[0].id;
}

// Gọi trước các route '/:kind' để 'main-items' không bị hiểu là loại danh mục.
function registerMainItems(router) {
  router.get('/main-items', manage, h(async (_req, res) => {
    res.json({ items: await mainItems(pool) });
  }));

  router.get('/main-items/moves', manage, h(async (_req, res) => {
    const r = await pool.query(
      `SELECT m.id, m.cost_code AS "costCode", m.from_item AS "from", m.to_item AS "to", m.moved_at AS "movedAt",
              (SELECT full_name FROM public_users WHERE id = m.moved_by) AS "movedBy"
       FROM main_item_moves m ORDER BY m.id DESC LIMIT 2000`,
    );
    res.json(r.rows);
  }));

  router.post('/main-items', manage, h(async (req, res) => {
    const { name } = z.object({ name: nameSchema }).parse(req.body);
    const id = await tx(async (c) => {
      await assertFreeName(c, name);
      return insertItem(c, req.user.id, name);
    });
    res.status(201).json({ id });
  }));

  router.put('/main-items/order', manage, h(async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.number().int().positive()).max(5000) }).parse(req.body);
    await tx(async (c) => {
      const before = (await c.query('SELECT id FROM main_items ORDER BY sort_order, name FOR UPDATE')).rows.map((r) => r.id);
      if (ids.length !== before.length || new Set(ids).size !== ids.length || !before.every((x) => ids.includes(x))) {
        throw new HttpError(409, 'STALE', 'Danh sách Main Item đã thay đổi, tải lại rồi sắp lại.');
      }
      for (const [i, id] of ids.entries()) await c.query('UPDATE main_items SET sort_order = $2 WHERE id = $1', [id, i + 1]);
      await audit(c, req.user.id, 'CATALOG_UPDATE', 'main_items', 'order', { ids: before }, { ids });
    });
    res.json({ ok: true });
  }));

  router.put('/main-items/assign', manage, h(async (req, res) => {
    const b = z.object({ codes: z.array(z.string()).min(1).max(5000), mainItem: z.string().max(1000).nullable() }).parse(req.body);
    const moved = await tx(async (c) => {
      const codes = [...new Set(b.codes)];
      if (b.mainItem !== null) {
        const target = (await c.query('SELECT active FROM main_items WHERE name = $1 FOR SHARE', [b.mainItem])).rows[0];
        if (!target) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy Main Item.');
        if (!target.active) throw new HttpError(409, 'INACTIVE', 'Main Item đã ngừng dùng.');
      }
      if ((await c.query('SELECT 1 FROM cost_codes WHERE code = ANY($1)', [codes])).rowCount !== codes.length) {
        throw new HttpError(400, 'BAD_CODE', 'Có mã chi phí không còn trong Danh mục.');
      }
      const changed = await setMainItem(c, req.user.id, codes, b.mainItem);
      if (changed.length) await audit(c, req.user.id, 'CATALOG_UPDATE', 'main_items', b.mainItem || '-', { codes: changed }, { mainItem: b.mainItem });
      return changed.length;
    });
    res.json({ moved });
  }));

  router.post('/main-items/import', manage, h(async (req, res) => {
    const cell = z.string().max(1000);
    const body = z.object({
      rows: z.array(z.object({ row: z.number().int(), mainItem: cell, costCode: cell })).min(1).max(5000),
      dryRun: z.boolean(),
    }).parse(req.body);
    const results = await tx(async (c) => {
      await c.query('LOCK TABLE main_items IN SHARE ROW EXCLUSIVE MODE');
      const codes = (await c.query('SELECT code, budget_level AS "mainItem" FROM cost_codes')).rows;
      const plan = planImport(body.rows, await mainItems(c), codes);
      if (body.dryRun) return plan.results;
      for (const name of plan.newItems) await insertItem(c, req.user.id, name);
      const byTarget = new Map();
      for (const m of plan.moves) byTarget.set(m.to, [...(byTarget.get(m.to) || []), m.code]);
      for (const [name, list] of byTarget) await setMainItem(c, req.user.id, list, name);
      await audit(c, req.user.id, 'CATALOG_UPDATE', 'main_items', 'import', null, { newItems: plan.newItems, moves: plan.moves });
      return plan.results;
    });
    res.json({ results });
  }));

  router.put('/main-items/:id', manage, h(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ name: nameSchema, active: z.boolean() }).parse(req.body);
    await tx(async (c) => {
      await assertFreeName(c, b.name, id);
      const old = (await c.query('SELECT name, active FROM main_items WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy Main Item.');
      await c.query('UPDATE main_items SET name = $2, active = $3 WHERE id = $1', [id, b.name, b.active]);
      if (old.name !== b.name) await mainItemRenamed(c, old.name, b.name);
      await audit(c, req.user.id, 'CATALOG_UPDATE', 'main_items', id, old, b);
    });
    res.json({ ok: true });
  }));
}

module.exports = { registerMainItems };
