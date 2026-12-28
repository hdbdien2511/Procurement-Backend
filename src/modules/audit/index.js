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

module.exports = { actorsOf, audit, hasActivity };
