// Hủy hồ sơ lỗi: không xác định được người duyệt, lập sai, nhận định sai. Chỉ ADMIN, không xóa dữ liệu.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('./modules/audit/index');
const { record } = require('./modules/workflow/index');
const budget = require('./modules/budget/index');
const suppliers = require('./modules/suppliers/index');
const { authenticate, requirePermission } = require('./modules/identity/index');
const { tx } = require('./shared/db');
const { h, HttpError } = require('./shared/http');

const recordsRouter = Router();
recordsRouter.use(authenticate);

// Mỗi module tự hủy hồ sơ của mình.
const OWNERS = Object.fromEntries([budget, suppliers].flatMap((m) => m.RECORD_TYPES.map((t) => [t, m])));

recordsRouter.post(
  '/:type/:id/cancel',
  requirePermission('record.cancel'),
  h(async (req, res) => {
    const { type } = req.params;
    if (!Object.prototype.hasOwnProperty.call(OWNERS, type)) throw new HttpError(404, 'NOT_FOUND', 'Không có loại hồ sơ này.');
    const id = z.coerce.number().int().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1).max(1000) }).parse(req.body);
    await tx(async (c) => {
      const before = await OWNERS[type].cancelRecord(c, type, id, reason);
      await record(c, { type, id, step: 'ADMIN', actorId: req.user.id, decision: 'CANCEL', comment: reason });
      await audit(c, req.user.id, 'RECORD_CANCEL', type, id, { status: before }, { status: 'CANCELLED', reason });
    });
    res.json({ ok: true });
  }),
);

module.exports = { recordsRouter };
