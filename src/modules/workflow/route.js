// Lưu đồ của một hồ sơ: từng bước ai xử lý, hạn nào, đã xong chưa.
const { roleHolders, rolesWithPermission } = require('../identity/index');
const { DEFAULT_SLA_DAYS, blockReason } = require('./engine');

const DONE = ['APPROVED', 'ACTIVE'];
const STOPPED = { RETURNED: 'returned', REJECTED: 'rejected', CANCELLED: 'cancelled' };

function stateOf(status, stepIndex, i) {
  if (DONE.includes(status) || i < stepIndex) return 'done';
  if (i !== stepIndex) return 'todo';
  return status === 'PENDING' ? 'current' : STOPPED[status] || 'todo';
}

// opts: {status, stepIndex, division, creatorIds, user, type}. Người lập không được tự duyệt nên không nằm trong danh sách.
async function describeFlow(c, flow, { status, stepIndex = 0, division = null, creatorIds = [], user, type }) {
  const roleNames = Object.fromEntries((await rolesWithPermission(c, `${type}.approve`)).map((r) => [r.code, r.name]));
  const holders = [];
  for (const step of flow || []) holders.push((await roleHolders(c, step.role, division)).filter((id) => !creatorIds.includes(id) && (!step.userId || step.userId === id)));
  const ids = [...new Set([...holders.flat(), ...(flow || []).flatMap((s) => [s.actorId, s.onBehalfOf]).filter(Boolean)])];
  const r = await c.query('SELECT id, full_name AS "fullName" FROM public_users WHERE id = ANY($1)', [ids]);
  const names = new Map(r.rows.map((u) => [u.id, u.fullName.replace(/\s*\(.*\)$/, '')]));

  return (flow || []).map((s, i) => {
    const state = stateOf(status, stepIndex, i);
    let mine = false;
    if (state === 'current') mine = !blockReason(flow, i, user, { creatorIds, division, type });
    else if (state === 'todo') mine = holders[i].includes(user.id);
    return {
      id: s.id, name: s.name, kind: s.kind, role: s.role, onFail: s.onFail || 'BOTH', roleName: roleNames[s.role] || null,
      slaDays: s.slaDays || DEFAULT_SLA_DAYS, dueAt: s.dueAt || null, actedAt: s.at || null, state, mine,
      actorName: s.actorId ? names.get(s.actorId) || null : null,
      onBehalfName: s.onBehalfOf ? names.get(s.onBehalfOf) || null : null,
      people: holders[i].map((id) => names.get(id)).filter(Boolean),
    };
  });
}

module.exports = { describeFlow };
