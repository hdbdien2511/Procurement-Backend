const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, can, requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { isExternal } = require('./audience');

const announcementRouter = Router();
announcementRouter.use(authenticate);

const body = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  level: z.enum(['INFO', 'WARNING']),
  active: z.boolean(),
});

// Quản trị thấy tất cả, người dùng nội bộ chỉ thấy thông báo đang bật.
announcementRouter.get(
  '/',
  h(async (req, res) => {
    const all = can(req.user, 'announcement.manage');
    if (!all && isExternal(req.user)) return res.json([]);
    const r = await pool.query(
      `SELECT id, title, body, level, active, created_at AS "createdAt" FROM announcements ${all ? '' : 'WHERE active'} ORDER BY id DESC LIMIT 200`,
    );
    res.json(r.rows);
  }),
);

announcementRouter.post(
  '/',
  requirePermission('announcement.manage'),
  h(async (req, res) => {
    const b = body.parse(req.body);
    const id = await tx(async (c) => {
      const r = await c.query(
        'INSERT INTO announcements (title, body, level, active, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [b.title, b.body, b.level, b.active, req.user.id],
      );
      await audit(c, req.user.id, 'ANNOUNCEMENT_CREATE', 'announcement', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

announcementRouter.put(
  '/:id',
  requirePermission('announcement.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = body.parse(req.body);
    await tx(async (c) => {
      const r = await c.query('UPDATE announcements SET title = $2, body = $3, level = $4, active = $5 WHERE id = $1', [id, b.title, b.body, b.level, b.active]);
      if (!r.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy thông báo.');
      await audit(c, req.user.id, 'ANNOUNCEMENT_UPDATE', 'announcement', id, null, b);
    });
    res.json({ ok: true });
  }),
);

announcementRouter.delete(
  '/:id',
  requirePermission('announcement.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const r = await c.query('DELETE FROM announcements WHERE id = $1 RETURNING title', [id]);
      if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy thông báo.');
      await audit(c, req.user.id, 'ANNOUNCEMENT_DELETE', 'announcement', id, r.rows[0], null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { announcementRouter };
