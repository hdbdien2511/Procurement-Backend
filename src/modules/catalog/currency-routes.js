const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const currencyRouter = Router();
currencyRouter.use(authenticate);

const body = z.object({
  name: z.string().trim().min(1).max(100),
  rate: z.number().min(0.000001).max(1e9),
  active: z.boolean(),
});

currencyRouter.get(
  '/',
  h(async (_req, res) => {
    const r = await pool.query('SELECT code, name, rate::float8 AS rate, active FROM currencies ORDER BY code');
    res.json(r.rows);
  }),
);

currencyRouter.post(
  '/',
  requirePermission('currency.manage'),
  h(async (req, res) => {
    const b = body.extend({ code: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Mã tiền gồm 3 chữ cái.') }).parse(req.body);
    await tx(async (c) => {
      await c.query('INSERT INTO currencies (code, name, rate, active) VALUES ($1,$2,$3,$4)', [b.code, b.name, b.rate, b.active]);
      await audit(c, req.user.id, 'CURRENCY_CREATE', 'currency', b.code, null, b);
    });
    res.status(201).json({ code: b.code });
  }),
);

currencyRouter.put(
  '/:code',
  requirePermission('currency.manage'),
  h(async (req, res) => {
    const b = body.parse(req.body);
    const { code } = req.params;
    if (code === 'VND' && (b.rate !== 1 || !b.active)) throw new HttpError(400, 'BASE_CURRENCY', 'VND là tiền gốc, không đổi tỷ giá hoặc ngừng dùng.');
    await tx(async (c) => {
      const old = await c.query('SELECT name, rate, active FROM currencies WHERE code = $1 FOR UPDATE', [code]);
      if (!old.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy loại tiền.');
      await c.query('UPDATE currencies SET name = $2, rate = $3, active = $4 WHERE code = $1', [code, b.name, b.rate, b.active]);
      await audit(c, req.user.id, 'CURRENCY_UPDATE', 'currency', code, old.rows[0], b);
    });
    res.json({ ok: true });
  }),
);

currencyRouter.delete(
  '/:code',
  requirePermission('currency.manage'),
  h(async (req, res) => {
    const { code } = req.params;
    if (code === 'VND') throw new HttpError(400, 'BASE_CURRENCY', 'Không xóa được VND.');
    try {
      await tx(async (c) => {
        const r = await c.query('DELETE FROM currencies WHERE code = $1 RETURNING code', [code]);
        if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy loại tiền.');
        await audit(c, req.user.id, 'CURRENCY_DELETE', 'currency', code, { code }, null);
      });
    } catch (e) {
      if (e.code === '23503') throw new HttpError(409, 'IN_USE', 'Loại tiền đã được sử dụng, chỉ có thể ngừng dùng.');
      throw e;
    }
    res.json({ ok: true });
  }),
);

module.exports = { currencyRouter };
