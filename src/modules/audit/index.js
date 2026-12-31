// Cổng giao tiếp của module. Module khác chỉ được require file này.
const { audit } = require('./log');

// Người đã thực hiện một trong các thao tác trên hồ sơ.
async function actorsOf(c, entity, entityId, actions) {
  const r = await c.query(
    'SELECT DISTINCT actor_id FROM audit_log WHERE entity = $1 AND entity_id = $2 AND action = ANY($3)',
    [entity, String(entityId), actions],
  );
  return r.rows.map((x) => x.actor_id);
}

async function hasActivity(c, userId) {
  return Boolean((await c.query('SELECT 1 FROM audit_log WHERE actor_id = $1 LIMIT 1', [userId])).rowCount);
}

// Nhật ký của một hồ sơ theo loại thao tác, mới nhất trước.
async function entriesOf(c, entity, entityId, actions, limit = 200) {
  const r = await c.query(
    `SELECT action, actor_id AS "actorId", before, after, created_at AS "createdAt" FROM audit_log
     WHERE entity = $1 AND entity_id = $2 AND action = ANY($3) ORDER BY id DESC LIMIT $4`,
    [entity, String(entityId), actions, limit],
  );
  return r.rows;
}

// Các lần đăng nhập gần nhất của chính người dùng.
async function recentLogins(c, userId, limit = 10) {
  const r = await c.query(
    `SELECT action, created_at AS "createdAt" FROM audit_log
     WHERE actor_id = $1 AND action IN ('LOGIN','LOGIN_SSO_MOCK','LOGIN_FAILED') ORDER BY id DESC LIMIT $2`,
    [userId, limit],
  );
  return r.rows;
}

module.exports = { actorsOf, audit, entriesOf, hasActivity, recentLogins };
