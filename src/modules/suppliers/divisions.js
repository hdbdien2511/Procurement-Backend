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
