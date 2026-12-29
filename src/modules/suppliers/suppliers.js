const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { advance, blockReason, assertCanDecide, startFlow, describeFlow, history, record } = require('../workflow/index');

const suppliersRouter = Router();
suppliersRouter.use(authenticate);

const COLS = `s.id, s.legal_name AS "legalName", s.tax_code AS "taxCode", s.address,
  s.bank_name AS "bankName", s.bank_account AS "bankAccount", s.group_id AS "groupId",
  g.name AS "groupName", s.approval_type AS "approvalType", s.linked_value::float8 AS "linkedValue",
  s.adhoc_reason AS "adhocReason", s.status, s.created_at AS "createdAt",
  s.decision_comment AS "decisionComment", cu.full_name AS "createdByName",
  s.flow, s.step_index AS "stepIndex", s.created_by AS "createdBy",
  ev.score::float8 AS score, ev.rank, ev.year AS "evaluationYear"`;
// Điểm và hạng lấy từ đợt đánh giá đã duyệt gần nhất.
const FROM = `FROM suppliers s JOIN supplier_groups g ON g.id = s.group_id JOIN public_users cu ON cu.id = s.created_by
  LEFT JOIN LATERAL (
    SELECT e.score, e.rank, e.year FROM supplier_evaluations e
    WHERE e.supplier_id = s.id AND e.status = 'APPROVED' ORDER BY e.year DESC, e.id DESC LIMIT 1
  ) ev ON true`;

const withDecide = (s, user) => ({
  ...s,
  canDecide: s.status === 'PENDING' && !blockReason(s.flow, s.stepIndex, user, { creatorIds: [s.createdBy], type: 'supplier' }),
});

suppliersRouter.get(
  '/groups',
  requirePermission('supplier.view'),
  h(async (_req, res) => {
    const r = await pool.query('SELECT id, name, parent_id AS "parentId" FROM supplier_groups ORDER BY name');
    res.json(r.rows);
  }),
);

suppliersRouter.post(
  '/groups',
  requirePermission('supplier_group.manage'),
  h(async (req, res) => {
    const b = z
      .object({ name: z.string().trim().min(1).max(200), parentId: z.number().int().nullish() })
      .parse(req.body);
    const id = await tx(async (c) => {
      const r = await c.query('INSERT INTO supplier_groups (name, parent_id) VALUES ($1,$2) RETURNING id', [
        b.name,
        b.parentId ?? null,
      ]);
      await audit(c, req.user.id, 'SUPPLIER_GROUP_CREATE', 'supplier_group', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

suppliersRouter.get(
  '/',
  requirePermission('supplier.view'),
  h(async (req, res) => {
    const q = z
      .object({
        q: z.string().trim().optional(),
        status: z.string().optional(),
        groupId: z.coerce.number().int().optional(),
      })
      .parse(req.query);
    const params = [];
    const where = [];
    if (q.q) {
      params.push(`%${q.q}%`);
      where.push(`(s.legal_name ILIKE $${params.length} OR s.tax_code ILIKE $${params.length})`);
    }
    if (q.status) { params.push(q.status); where.push(`s.status = $${params.length}`); }
    if (q.groupId) { params.push(q.groupId); where.push(`s.group_id = $${params.length}`); }
    const r = await pool.query(
      `SELECT ${COLS} ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.id DESC LIMIT 200`,
      params,
    );
    res.json(r.rows.map((s) => withDecide(s, req.user)));
  }),
);

suppliersRouter.get(
  '/:id',
  requirePermission('supplier.view'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const r = await pool.query(`SELECT ${COLS} ${FROM} WHERE s.id = $1`, [id]);
    if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy nhà cung cấp.');
    res.json({ ...withDecide(r.rows[0], req.user), approvals: await history(pool, 'supplier', id) });
  }),
);

const createSchema = z
  .object({
    legalName: z.string().trim().min(1).max(300),
    taxCode: z.string().trim().regex(/^\d{10}(-?\d{3})?$/, 'Mã số thuế gồm 10 hoặc 13 chữ số.'),
    address: z.string().trim().min(1).max(500),
    bankName: z.string().trim().min(1).max(200),
    bankAccount: z.string().trim().regex(/^\d{6,20}$/, 'Số tài khoản gồm 6-20 chữ số.'),
    groupId: z.number().int(),
    approvalType: z.enum(['ANNUAL', 'AD_HOC']),
    linkedValue: z.number().positive().max(1e15).nullish(),
    adhocReason: z.string().trim().min(1).max(1000).nullish(),
  })
  .refine((v) => v.approvalType === 'ANNUAL' || (v.linkedValue != null && v.adhocReason), {
    message: 'Bổ sung đột xuất cần giá trị gói liên quan và lý do.',
  });

suppliersRouter.post(
  '/',
  requirePermission('supplier.create'),
  h(async (req, res) => {
    const b = createSchema.parse(req.body);
    const id = await tx(async (c) => {
      const dup = await c.query("SELECT id FROM suppliers WHERE tax_code = $1 AND status <> 'CANCELLED'", [b.taxCode]);
      if (dup.rows[0]) {
        throw new HttpError(
          409,
          'DUPLICATE',
          `Dữ liệu đã tồn tại trên hệ thống (Mã tham chiếu: NCC-${dup.rows[0].id}). Không thể tạo trùng.`,
        );
      }
      const flow = await startFlow(c, 'supplier', b.approvalType === 'AD_HOC' ? b.linkedValue : 0);
      const r = await c.query(
        `INSERT INTO suppliers (legal_name, tax_code, address, bank_name, bank_account, group_id,
                                approval_type, linked_value, adhoc_reason, created_by, flow)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
        [
          b.legalName, b.taxCode, b.address, b.bankName, b.bankAccount, b.groupId,
          b.approvalType, b.linkedValue ?? null, b.adhocReason ?? null, req.user.id, JSON.stringify(flow),
        ],
      );
      await audit(c, req.user.id, 'SUPPLIER_CREATE', 'supplier', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

// Bổ sung đủ hồ sơ NCC Nháp rồi gửi duyệt. Người bổ sung là người lập, không được tự duyệt.
suppliersRouter.put(
  '/:id',
  requirePermission('supplier.create'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = createSchema.parse(req.body);
    await tx(async (c) => {
      const s = (await c.query('SELECT status FROM suppliers WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!s) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy nhà cung cấp.');
      if (s.status !== 'DRAFT') throw new HttpError(409, 'BAD_STATE', 'Chỉ bổ sung được hồ sơ Nháp.');
      const dup = await c.query("SELECT id FROM suppliers WHERE tax_code = $1 AND status <> 'CANCELLED' AND id <> $2", [b.taxCode, id]);
      if (dup.rows[0]) throw new HttpError(409, 'DUPLICATE', `Mã số thuế đã thuộc NCC-${dup.rows[0].id}.`);
      const flow = await startFlow(c, 'supplier', b.approvalType === 'AD_HOC' ? b.linkedValue : 0);
      await c.query(
        `UPDATE suppliers SET legal_name = $2, tax_code = $3, address = $4, bank_name = $5, bank_account = $6,
           group_id = $7, approval_type = $8, linked_value = $9, adhoc_reason = $10, created_by = $11, flow = $12,
           status = 'PENDING', step_index = 0 WHERE id = $1`,
        [id, b.legalName, b.taxCode, b.address, b.bankName, b.bankAccount, b.groupId,
          b.approvalType, b.linkedValue ?? null, b.adhocReason ?? null, req.user.id, JSON.stringify(flow)],
      );
      await audit(c, req.user.id, 'SUPPLIER_SUBMIT', 'supplier', id, { status: 'DRAFT' }, b);
    });
    res.json({ ok: true });
  }),
);

// Quy trình dự kiến trước khi gửi hồ sơ.
suppliersRouter.post(
  '/route-preview',
  requirePermission('supplier.create'),
  h(async (req, res) => {
    const b = z.object({ approvalType: z.enum(['ANNUAL', 'AD_HOC']), linkedValue: z.number().min(0).max(1e15).nullish() }).parse(req.body);
    const flow = await startFlow(pool, 'supplier', b.approvalType === 'AD_HOC' ? b.linkedValue || 0 : 0);
    const steps = await describeFlow(pool, flow, { status: 'DRAFT', creatorIds: [req.user.id], user: req.user, type: 'supplier' });
    res.json({ preview: true, problem: null, status: 'DRAFT', steps });
  }),
);

suppliersRouter.get(
  '/:id/route',
  requirePermission('supplier.view'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const s = (await pool.query('SELECT flow, step_index, status, created_by, approval_type, linked_value FROM suppliers WHERE id = $1', [id])).rows[0];
    if (!s) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy nhà cung cấp.');
    const preview = s.status === 'DRAFT';
    const flow = preview ? await startFlow(pool, 'supplier', s.approval_type === 'AD_HOC' ? Number(s.linked_value) : 0) : s.flow;
    const steps = await describeFlow(pool, flow, {
      status: s.status, stepIndex: preview ? 0 : s.step_index, creatorIds: preview ? [] : [s.created_by], user: req.user, type: 'supplier',
    });
    res.json({ preview, problem: null, status: s.status, steps });
  }),
);

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().max(1000).nullish(),
});

suppliersRouter.post(
  '/:id/decision',
  requirePermission('supplier.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const b = decisionSchema.parse(req.body);
    if (b.decision === 'REJECT' && !(b.comment && b.comment.trim())) {
      throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi từ chối.');
    }
    await tx(async (c) => {
      const r = await c.query('SELECT * FROM suppliers WHERE id = $1 FOR UPDATE', [id]);
      const s = r.rows[0];
      if (!s) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy nhà cung cấp.');

      if (s.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Hồ sơ đã được xử lý.');
      const onBehalfOf = assertCanDecide(s.flow, s.step_index, user, {
        creatorIds: [s.created_by], type: 'supplier',
        amount: b.decision === 'APPROVE' ? Number(s.linked_value || 0) : undefined,
      });
      const step = s.flow[s.step_index].role;
      const moved = advance(s.flow, s.step_index, user.id, onBehalfOf);
      let status = 'REJECTED';
      if (b.decision === 'APPROVE') {
        status = moved.done ? 'APPROVED' : 'PENDING';
        await c.query('UPDATE suppliers SET flow = $2, step_index = $3 WHERE id = $1', [
          id, JSON.stringify(moved.flow), moved.stepIndex,
        ]);
      }
      const final = status !== 'PENDING';
      await c.query(
        `UPDATE suppliers SET status = $2,
           decided_by = CASE WHEN $5 THEN $3 ELSE decided_by END,
           decided_at = CASE WHEN $5 THEN now() ELSE decided_at END,
           decision_comment = $4 WHERE id = $1`,
        [id, status, user.id, b.comment || null, final],
      );
      await record(c, {
        type: 'supplier', id, step, actorId: user.id, decision: b.decision,
        comment: b.comment || null, onBehalfOf, kind: s.flow[s.step_index].kind || null,
      });
      await audit(c, user.id, `SUPPLIER_${b.decision}`, 'supplier', id, { status: s.status }, { status });
    });
    res.json({ ok: true });
  }),
);

module.exports = { suppliersRouter };
