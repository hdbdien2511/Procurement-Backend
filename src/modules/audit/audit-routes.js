// Tra cứu nhật ký truy vết, chỉ đọc (BR-12).
const { Router } = require('express');
const { authenticate, requirePermission } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');

const auditRouter = Router();
auditRouter.use(authenticate, requirePermission('audit.view'));

// SUPER_ADMIN chỉ thấy nhật ký CNTT, ADMIN chỉ thấy nghiệp vụ và phân quyền, kiểm toán thấy tất cả.
const IT_ENTITIES = ['user', 'feedback', 'announcement', 'deploy'];
function domainFilter(user) {
  if (user.roles.includes('SUPER_ADMIN')) return { where: 'WHERE a.entity = ANY($1)', params: [IT_ENTITIES] };
  if (user.roles.includes('ADMIN')) return { where: 'WHERE NOT (a.entity = ANY($1))', params: [['user', 'feedback', 'deploy']] };
  return { where: '', params: [] };
}

auditRouter.get(
  '/',
  h(async (req, res) => {
    const { where, params } = domainFilter(req.user);
    const r = await pool.query(
      `SELECT a.id, a.action, a.entity, a.entity_id AS "entityId", a.before, a.after, a.created_at AS "createdAt",
              u.full_name AS "actorName"
       FROM audit_log a LEFT JOIN public_users u ON u.id = a.actor_id ${where} ORDER BY a.id DESC LIMIT 1000`,
      params,
    );
    res.json(r.rows);
  }),
);

module.exports = { auditRouter };
