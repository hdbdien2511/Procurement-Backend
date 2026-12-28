// Hủy hồ sơ lỗi: không xác định được người duyệt, lập sai, nhận định sai. Chỉ ADMIN, không xóa dữ liệu.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('./audit');
const { authenticate, requirePermission } = require('./auth/middleware');
const { tx } = require('./db');
const { h, HttpError } = require('./http');

const recordsRouter = Router();
recordsRouter.use(authenticate);

// Chỉ hồ sơ chưa duyệt xong: chưa ghi sổ ngân sách nên hủy không đổi số liệu.
const TYPES = {
  budget_plan: { table: 'budget_plans', from: ['DRAFT', 'PENDING', 'RETURNED'] },
  budget_adjustment: { table: 'budget_adjustments', from: ['PENDING'], commentColumn: true },
  supplier: { table: 'suppliers', from: ['PENDING'], commentColumn: true },
  supplier_evaluation: { table: 'supplier_evaluations', from: ['OPEN', 'PENDING'], commentColumn: true },
};

recordsRouter.post(
  '/:type/:id/cancel',
  requirePermission('record.cancel'),
  h(async (req, res) => {
    const { type } = req.params;
    if (!Object.prototype.hasOwnProperty.call(TYPES, type)) throw new HttpError(404, 'NOT_FOUND', 'Không có loại hồ sơ này.');
    const { table, from, commentColumn } = TYPES[type];
    const id = z.coerce.number().int().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body);
    await tx(async (c) => {
      const row = (await c.query(`SELECT status FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
      if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ.');
      if (!from.includes(row.status)) {
        throw new HttpError(409, 'BAD_STATE', 'Chỉ hủy được hồ sơ chưa duyệt xong.');
      }
      if (type === 'supplier') {
        const running = await c.query(
          "SELECT id FROM supplier_evaluations WHERE supplier_id = $1 AND status IN ('OPEN','PENDING')",
          [id],
        );
        if (running.rows[0]) {
          throw new HttpError(409, 'IN_USE', `NCC đang có đợt đánh giá #${running.rows[0].id}, hãy hủy đợt đó trước.`);
        }
      }
      await c.query(`UPDATE ${table} SET status = 'CANCELLED' WHERE id = $1`, [id]);
      if (commentColumn) await c.query(`UPDATE ${table} SET decision_comment = $2 WHERE id = $1`, [id, reason]);
      await c.query(
        "INSERT INTO approvals (entity_type, entity_id, step, actor_id, decision, comment) VALUES ($1,$2,'ADMIN',$3,'CANCEL',$4)",
        [type, id, req.user.id, reason],
      );
      await audit(c, req.user.id, 'RECORD_CANCEL', type, id, { status: row.status }, { status: 'CANCELLED', reason });
    });
    res.json({ ok: true });
  }),
);

module.exports = { recordsRouter };
