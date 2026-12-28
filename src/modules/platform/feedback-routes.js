const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, can, requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const MAX_IMAGES = 4;
const MAX_BYTES = 2 * 1024 * 1024;
// Kiểm tra chữ ký file, không tin MIME do client khai. Không nhận SVG.
const SIGNATURES = {
  'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47',
  'image/jpeg': (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff',
  'image/gif': (b) => b.subarray(0, 4).toString() === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
};

function decodeImage(url) {
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url);
  const data = m && Buffer.from(m[2], 'base64');
  if (!data || data.length > MAX_BYTES || !SIGNATURES[m[1]](data)) {
    throw new HttpError(400, 'BAD_IMAGE', 'Ảnh phải là PNG, JPG, GIF hoặc WEBP và không quá 2MB.');
  }
  return { mime: m[1], data };
}

const feedbackRouter = Router();
feedbackRouter.use(authenticate);

const isAdmin = (user) => can(user, 'feedback.manage');

const SELECT = `SELECT f.id, f.title, f.description, f.page, f.severity, f.status, f.admin_note AS "adminNote",
    f.created_by AS "createdBy", u.full_name AS "createdByName", f.created_at AS "createdAt",
    (SELECT count(*)::int FROM feedback_images WHERE feedback_id = f.id) AS "imageCount"
  FROM feedback f JOIN public_users u ON u.id = f.created_by`;

feedbackRouter.get(
  '/',
  h(async (req, res) => {
    const own = !isAdmin(req.user);
    const r = await pool.query(`${SELECT} ${own ? 'WHERE f.created_by = $1' : ''} ORDER BY f.id DESC LIMIT 500`, own ? [req.user.id] : []);
    res.json(r.rows);
  }),
);

feedbackRouter.get(
  '/:id',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const row = (await pool.query(`${SELECT} WHERE f.id = $1`, [id])).rows[0];
    if (!row || (!isAdmin(req.user) && row.createdBy !== req.user.id)) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
    const images = await pool.query('SELECT mime, data FROM feedback_images WHERE feedback_id = $1 ORDER BY id', [id]);
    res.json({ ...row, images: images.rows.map((i) => `data:${i.mime};base64,${i.data.toString('base64')}`) });
  }),
);

feedbackRouter.post(
  '/',
  h(async (req, res) => {
    const b = z
      .object({
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().min(1).max(5000),
        page: z.string().max(200).nullish(),
        severity: z.enum(['LOW', 'NORMAL', 'HIGH']),
        images: z.array(z.string()).max(MAX_IMAGES, `Tối đa ${MAX_IMAGES} ảnh.`),
      })
      .parse(req.body);
    const images = b.images.map(decodeImage);
    const id = await tx(async (c) => {
      const r = await c.query(
        'INSERT INTO feedback (title, description, page, severity, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [b.title, b.description, b.page || null, b.severity, req.user.id],
      );
      for (const img of images) {
        await c.query('INSERT INTO feedback_images (feedback_id, mime, data) VALUES ($1,$2,$3)', [r.rows[0].id, img.mime, img.data]);
      }
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

feedbackRouter.put(
  '/:id',
  requirePermission('feedback.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = z
      .object({ status: z.enum(['NEW', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']), adminNote: z.string().max(2000).nullish() })
      .parse(req.body);
    await tx(async (c) => {
      const r = await c.query('UPDATE feedback SET status = $2, admin_note = $3, updated_at = now() WHERE id = $1', [id, b.status, b.adminNote || null]);
      if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
      await audit(c, req.user.id, 'FEEDBACK_UPDATE', 'feedback', id, null, b);
    });
    res.json({ ok: true });
  }),
);

feedbackRouter.delete(
  '/:id',
  requirePermission('feedback.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const r = await c.query('DELETE FROM feedback WHERE id = $1 RETURNING title', [id]);
      if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
      await audit(c, req.user.id, 'FEEDBACK_DELETE', 'feedback', id, r.rows[0], null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { feedbackRouter };
