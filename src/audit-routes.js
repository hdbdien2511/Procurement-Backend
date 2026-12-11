// Tra cứu nhật ký truy vết, chỉ đọc (BR-12).
const { Router } = require('express');
const { authenticate, requireRole } = require('./auth/middleware');
const { pool } = require('./db');
const { h } = require('./http');

const auditRouter = Router();
auditRouter.use(authenticate, requireRole('SYSTEM_ADMIN', 'INTERNAL_AUDITOR'));

auditRouter.get(
  '/',
  h(async (_req, res) => {
    const r = await pool.query(
      `SELECT a.id, a.action, a.entity, a.entity_id AS "entityId", a.before, a.after, a.created_at AS "createdAt",
              u.full_name AS "actorName"
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 1000`,
    );
    res.json(r.rows);
  }),
);

module.exports = { auditRouter };
