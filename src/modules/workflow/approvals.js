// Lịch sử duyệt dùng chung cho mọi loại hồ sơ.
async function record(c, { type, id, step, actorId, decision, comment = null, onBehalfOf = null, kind = null }) {
  await c.query(
    'INSERT INTO approvals (entity_type, entity_id, step, actor_id, decision, comment, on_behalf_of, kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [type, id, step, actorId, decision, comment, onBehalfOf, kind],
  );
}

async function history(c, type, id) {
  const r = await c.query(
    `SELECT a.id, a.step, a.kind, a.decision, a.comment, a.created_at AS "createdAt",
            u.full_name || COALESCE(' (thay ' || b.full_name || ')', '') AS "actorName"
     FROM approvals a JOIN public_users u ON u.id = a.actor_id LEFT JOIN public_users b ON b.id = a.on_behalf_of
     WHERE a.entity_type = $1 AND a.entity_id = $2 ORDER BY a.id`,
    [type, id],
  );
  return r.rows;
}

module.exports = { history, record };
