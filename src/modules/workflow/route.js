// Lưu đồ của một hồ sơ: từng bước ai xử lý, hạn nào, đã xong chưa.
const { roleHolders, rolesWithPermission } = require('../identity/index');
const { DEFAULT_SLA_DAYS, blockReason, externalBlock, namedOn, selfAllowed } = require('./engine');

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
  for (const step of flow || []) holders.push((await roleHolders(c, step.role, namedOn(step).length ? null : division)).filter((id) => (selfAllowed(type, step) || !creatorIds.includes(id)) && (!namedOn(step).length || namedOn(step).includes(id))));
  const ids = [...new Set([...holders.flat(), ...(flow || []).flatMap((s) => [s.actorId, s.onBehalfOf, s.external?.recordedBy, s.external?.confirmedBy]).filter(Boolean)])];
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
      // Ký ngoài: hiện người ký trên bằng chứng, không ghi người xác nhận là người duyệt.
      actorName: s.external?.confirmedBy
        ? `${s.external.signer} (ký ngoài; ${names.get(s.external.recordedBy)} ghi nhận, ${names.get(s.external.confirmedBy)} xác nhận)`
        : s.actorId ? names.get(s.actorId) || null : null,
      externalRole: s.externalRole || null,
      onBehalfName: s.onBehalfOf ? names.get(s.onBehalfOf) || null : null,
      people: holders[i].map((id) => names.get(id)).filter(Boolean),
    };
  });
}

// Phần ký ngoài của bước đang chờ, theo người đang xem.
async function externalInfo(c, flow, index, user, ctx) {
  const step = flow?.[index];
  if (!step?.externalRole) return null;
  const can = (phase) => !externalBlock(flow, index, user, { ...ctx, phase });
  let pending = null;
  if (step.external) {
    const r = await c.query('SELECT full_name AS "fullName" FROM public_users WHERE id = $1', [step.external.recordedBy]);
    pending = { ...step.external, recordedByName: r.rows[0]?.fullName.replace(/\s*\(.*\)$/, '') || null };
  }
  return { stepName: step.name, canRecord: can('record'), canConfirm: can('confirm'), pending };
}

module.exports = { describeFlow, externalInfo };
