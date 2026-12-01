async function audit(c, actorId, action, entity, entityId, before, after) {
  await c.query(
    'INSERT INTO audit_log (actor_id, action, entity, entity_id, before, after) VALUES ($1,$2,$3,$4,$5,$6)',
    [
      actorId,
      action,
      entity,
      entityId === null || entityId === undefined ? null : String(entityId),
      before === undefined ? null : JSON.stringify(before),
      after === undefined ? null : JSON.stringify(after),
    ],
  );
}

module.exports = { audit };
