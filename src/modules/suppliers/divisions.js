// Danh mục NCC của từng Phòng ban. NCC dùng chung toàn công ty, mỗi Phòng ban giữ danh sách riêng.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertWriteDivision, authenticate, can, requirePermission, viewDivisions } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { summarize } = require('./scoring');

const supplierDivisionsRouter = Router();
supplierDivisionsRouter.use(authenticate);

// Đơn vị tổng hợp (mở đợt đánh giá, chấm phần FAD) xem mọi Phòng ban.
const scopeOf = (user) => (can(user, 'supplier_eval.manage') || can(user, 'supplier_eval.fad') ? null : viewDivisions(user));

const LIST = `SELECT sd.id, sd.supplier_id AS "supplierId", s.legal_name AS "supplierName", s.tax_code AS "taxCode",
    s.status AS "supplierStatus", g.name AS "groupName", sd.division, d.group_name AS "divisionGroup",
    sd.category, sd.service_type AS "serviceType", sd.code_l9 AS "codeL9", sd.service_detail AS "serviceDetail",
    sd.frequency, sd.cooperation, sd.note,
    ev.year, ev.score::float8 AS score, ev.rank, ev.criteria, ev.sheets, ev.fad_document AS "fadDocument",
    ev.fad_credit AS "fadCredit", ev.fad_note AS "fadNote"
  FROM supplier_divisions sd
  JOIN suppliers s ON s.id = sd.supplier_id
  JOIN supplier_groups g ON g.id = s.group_id
  JOIN public_divisions d ON d.code = sd.division
  LEFT JOIN LATERAL (
    SELECT e.year, e.score, e.rank, e.criteria, e.fad_document, e.fad_credit, e.fad_note,
      (SELECT json_agg(r.scores) FROM evaluation_raters r WHERE r.evaluation_id = e.id AND r.submitted_at IS NOT NULL) AS sheets
    FROM supplier_evaluations e WHERE e.supplier_id = s.id AND e.status = 'APPROVED'
    ORDER BY e.year DESC, e.id DESC LIMIT 1
  ) ev ON true
  WHERE s.status <> 'CANCELLED' AND ($1::text[] IS NULL OR sd.division = ANY($1))
  ORDER BY sd.division, s.legal_name, sd.id`;

supplierDivisionsRouter.get(
  '/',
  requirePermission('supplier_list.view'),
  h(async (req, res) => {
    const user = req.user;
    const rows = (await pool.query(LIST, [scopeOf(user)])).rows;
    const canEdit = (division) => can(user, 'supplier_list.manage') && (user.writeAll || user.divisions.includes(division));
    res.json(rows.map(({ criteria, sheets, ...row }) => ({
      ...row,
      ...(criteria && sheets ? summarize(criteria, sheets, row.fadDocument, row.fadCredit) : {}),
      canEdit: canEdit(row.division),
    })));
  }),
);

// Dữ liệu cho form: chỉ các Phòng ban người dùng được ghi.
supplierDivisionsRouter.get(
  '/options',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const user = req.user;
    const divisions = await pool.query(
      `SELECT code, name, group_name AS "groupName" FROM public_divisions
       WHERE active AND ($1::text[] IS NULL OR code = ANY($1)) ORDER BY group_name, code`,
      [user.writeAll ? null : user.divisions],
    );
    const suppliers = await pool.query(
      `SELECT id, legal_name AS "legalName", tax_code AS "taxCode" FROM suppliers
       WHERE status NOT IN ('REJECTED','CANCELLED') ORDER BY legal_name`,
    );
    res.json({ divisions: divisions.rows, suppliers: suppliers.rows });
  }),
);

const text = z.string().trim().max(200).nullish();
const detailSchema = z.object({
  category: text,
  serviceType: text,
  codeL9: text,
  serviceDetail: z.string().trim().min(1).max(300),
  frequency: text,
  cooperation: text,
  note: z.string().trim().max(1000).nullish(),
});
const createSchema = detailSchema.extend({ supplierId: z.number().int(), division: z.string().min(1) });

const values = (b) => [
  b.category || null, b.serviceType || null, b.codeL9 || null, b.serviceDetail, b.frequency || null,
  b.cooperation || null, b.note || null,
];

const duplicate = (e) => (e.code === '23505'
  ? new HttpError(409, 'DUPLICATE', 'Phòng ban đã có NCC này với cùng chi tiết dịch vụ.')
  : e);

async function lockEntry(c, id, user) {
  const row = (await c.query('SELECT * FROM supplier_divisions WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy dòng NCC.');
  assertWriteDivision(user, row.division);
  return row;
}

const idOf = (req) => z.coerce.number().int().parse(req.params.id);

supplierDivisionsRouter.post(
  '/',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const b = createSchema.parse(req.body);
    assertWriteDivision(req.user, b.division);
    const id = await tx(async (c) => {
      const s = (await c.query('SELECT status FROM suppliers WHERE id = $1', [b.supplierId])).rows[0];
      if (!s || ['REJECTED', 'CANCELLED'].includes(s.status)) {
        throw new HttpError(422, 'BAD_SUPPLIER', 'Nhà cung cấp không tồn tại, đã bị từ chối hoặc đã hủy.');
      }
      const r = await c.query(
        `INSERT INTO supplier_divisions (supplier_id, division, category, service_type, code_l9, service_detail,
                                         frequency, cooperation, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [b.supplierId, b.division, ...values(b), req.user.id],
      ).catch((e) => { throw duplicate(e); });
      await audit(c, req.user.id, 'SUPPLIER_LIST_ADD', 'supplier_division', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

const short = z.string().max(300).nullish();
const importSchema = z.object({
  dryRun: z.boolean(),
  rows: z.array(z.object({
    row: z.number().int(), supplierName: short, division: short, category: short, serviceType: short,
    codeL9: short, serviceDetail: short, frequency: short, cooperation: short, note: z.string().max(1000).nullish(),
  })).min(1).max(1000, 'Tối đa 1000 dòng mỗi lần nạp.'),
});

const clean = (v) => String(v || '').normalize('NFC').replace(/\s+/g, ' ').trim();
const DRY_RUN = Symbol('dry-run');

// NCC chưa có thì tạo Nháp; nhóm NCC lấy theo Loại hình.
async function draftSupplier(c, name, groupName, userId) {
  let group = (await c.query('SELECT id FROM supplier_groups WHERE lower(name) = lower($1) ORDER BY id LIMIT 1', [groupName])).rows[0];
  group ||= (await c.query('INSERT INTO supplier_groups (name) VALUES ($1) RETURNING id', [groupName])).rows[0];
  return (await c.query(
    `INSERT INTO suppliers (legal_name, group_id, approval_type, status, created_by)
     VALUES ($1,$2,'ANNUAL','DRAFT',$3) RETURNING id`,
    [name, group.id, userId],
  )).rows[0].id;
}

async function importRow(c, user, item, known) {
  const name = clean(item.supplierName);
  const division = clean(item.division).toUpperCase();
  const serviceDetail = clean(item.serviceDetail);
  const fail = (message) => ({ row: item.row, supplierName: name, division, status: 'error', message });
  if (!name || !division || !serviceDetail) return fail('Thiếu tên NCC, Phòng ban hoặc chi tiết dịch vụ.');
  if (!known.divisions.has(division)) return fail(`Phòng ban ${division} chưa có trong Danh mục.`);
  if (!user.writeAll && !user.divisions.includes(division)) return fail(`Bạn không được ghi cho Phòng ban ${division}.`);
  const key = name.toLowerCase();
  let id = known.suppliers.get(key);
  let status = 'added';
  if (!id) {
    id = await draftSupplier(c, name, clean(item.serviceType) || 'Chưa phân nhóm', user.id);
    known.suppliers.set(key, id);
    status = 'new';
  }
  const r = await c.query(
    `INSERT INTO supplier_divisions (supplier_id, division, category, service_type, code_l9, service_detail,
                                     frequency, cooperation, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (division, supplier_id, service_detail) DO NOTHING`,
    [id, division, ...values({ ...item, serviceDetail }), user.id],
  );
  return { row: item.row, supplierName: name, division, status: r.rowCount ? status : 'duplicate' };
}

supplierDivisionsRouter.post(
  '/import',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const b = importSchema.parse(req.body);
    let results = [];
    try {
      await tx(async (c) => {
        const divisions = await c.query('SELECT code FROM public_divisions WHERE active');
        const suppliers = await c.query("SELECT id, legal_name FROM suppliers WHERE status NOT IN ('REJECTED','CANCELLED') ORDER BY id DESC");
        const known = {
          divisions: new Set(divisions.rows.map((d) => d.code)),
          suppliers: new Map(suppliers.rows.map((s) => [clean(s.legal_name).toLowerCase(), s.id])),
        };
        results = [];
        for (const item of b.rows) results.push(await importRow(c, req.user, item, known));
        // Xem trước: chạy y như thật rồi hoàn tác.
        if (b.dryRun) throw DRY_RUN;
        await audit(c, req.user.id, 'SUPPLIER_LIST_IMPORT', 'supplier_division', null, null, { rows: results });
      });
    } catch (e) {
      if (e !== DRY_RUN) throw e;
    }
    res.json({ results });
  }),
);

supplierDivisionsRouter.put(
  '/:id',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const id = idOf(req);
    const b = detailSchema.parse(req.body);
    await tx(async (c) => {
      const before = await lockEntry(c, id, req.user);
      await c.query(
        `UPDATE supplier_divisions SET category = $2, service_type = $3, code_l9 = $4, service_detail = $5,
           frequency = $6, cooperation = $7, note = $8, updated_by = $9, updated_at = now() WHERE id = $1`,
        [id, ...values(b), req.user.id],
      ).catch((e) => { throw duplicate(e); });
      await audit(c, req.user.id, 'SUPPLIER_LIST_UPDATE', 'supplier_division', id, before, b);
    });
    res.json({ ok: true });
  }),
);

supplierDivisionsRouter.delete(
  '/:id',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const id = idOf(req);
    await tx(async (c) => {
      const before = await lockEntry(c, id, req.user);
      await c.query('DELETE FROM supplier_divisions WHERE id = $1', [id]);
      await audit(c, req.user.id, 'SUPPLIER_LIST_REMOVE', 'supplier_division', id, before, null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { supplierDivisionsRouter };
