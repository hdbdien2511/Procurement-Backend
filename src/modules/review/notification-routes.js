// Thông báo trong app: mỗi người chỉ đọc được thông báo của mình.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { pool } = require('../../shared/db');
const { ANY, wrap } = require('./http');

function registerNotificationRoutes(router) {
  router.get('/notifications', requirePermission(...ANY), wrap(async (req, res) => {
    const items = (await pool.query(
      `SELECT id, case_id AS "caseId", title, body, link, read_at AS "readAt", created_at AS "createdAt"
       FROM review_notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 20`,
      [req.user.id],
    )).rows;
    const unread = (await pool.query('SELECT count(*)::int AS n FROM review_notifications WHERE user_id = $1 AND read_at IS NULL', [req.user.id])).rows[0].n;
    res.json({ unread, items });
  }));

  router.post('/notifications/read', requirePermission(...ANY), wrap(async (req, res) => {
    const { id } = z.object({ id: z.number().int().positive().nullish() }).parse(req.body);
    await pool.query(
      'UPDATE review_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL AND ($2::int IS NULL OR id = $2)',
      [req.user.id, id || null],
    );
    res.json({ ok: true });
  }));
}

module.exports = { registerNotificationRoutes };
