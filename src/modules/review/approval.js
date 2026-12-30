// Phê duyệt trên hệ thống: sau khi đạt rà soát, hồ sơ đi qua các bước cấu hình ở "Luồng phê duyệt".
const { activeRates, priceLine } = require('../catalog/index');
const { userProfile } = require('../identity/index');
const { advance, assertCanDecide, failAllowed, getOptions, previewSteps, record, roleStepHolders, startFlow } = require('../workflow/index');
const { HttpError } = require('../../shared/http');
const notify = require('./notify');
const repo = require('./repo');
const { holdBudget, reasonOf, sourceException } = require('./signing');

const FLOW_TYPE = { TO_TRINH: 'to_trinh', HOP_DONG: 'hop_dong', PHU_LUC: 'phu_luc' };
const WAITING = 'CHO_DUYET';
const OUTCOMES = {
  APPROVE: { status: 'DA_KY_DUYET', title: 'Hồ sơ đã được phê duyệt' },
  RETURN: { status: 'CHO_BO_SUNG', title: 'Hồ sơ quay lại vòng rà soát' },
  REJECT: { status: 'KHONG_DUYET', title: 'Hồ sơ không được duyệt' },
};

async function scopeOf(c, division) {
  const r = await c.query('SELECT group_name FROM public_divisions WHERE code = $1', [division]);
  return { division, groupName: r.rows[0]?.group_name || null };
}

// Ngưỡng của luồng tính bằng VND. Không biết giá trị thì đi đủ mọi bước có ngưỡng.
async function amountVnd(c, kase) {
  if (kase.amount === null || kase.amount === undefined) return Infinity;
  if (!kase.currency || kase.currency === 'VND') return kase.amount;
  return priceLine(await activeRates(c), { amount: kase.amount, currency: kase.currency })?.amount ?? Infinity;
}

async function mode(c, docType, division) {
  return (await getOptions(c, FLOW_TYPE[docType], await scopeOf(c, division))).approval;
}

// Người đang giữ bước hiện tại, không gồm người đề xuất.
async function notifyStep(c, kase, step) {
  for (const id of await roleStepHolders(c, step, kase.division)) {
    if (id === kase.requesterId) continue;
    await notify.enqueue(c, { to: await userProfile(c, id), kase, subject: 'Hồ sơ chờ bạn phê duyệt', body: `Hồ sơ ${kase.code} chờ bước "${step.name}".` });
  }
}

async function start(c, kase) {
  const flow = await startFlow(c, FLOW_TYPE[kase.docType], {
    ...(await scopeOf(c, kase.division)), amount: await amountVnd(c, kase), creatorIds: [kase.requesterId], requireHolders: true,
  });
  if (!flow.length) throw new HttpError(409, 'NO_APPROVER', 'Luồng phê duyệt không có bước nào cho hồ sơ này. Nhờ quản trị sửa luồng.');
  await c.query('UPDATE review_cases SET flow = $2, step_index = 0 WHERE id = $1', [kase.id, JSON.stringify(flow)]);
  await notifyStep(c, kase, flow[0]);
}

async function preview(c, docType, division, requesterId) {
  const scope = await scopeOf(c, division);
  const approval = (await getOptions(c, FLOW_TYPE[docType], scope)).approval;
  return { approval, steps: approval === 'SYSTEM' ? await previewSteps(c, FLOW_TYPE[docType], scope, requesterId) : [] };
}

async function decide(c, actor, caseId, b) {
  const kase = await repo.lockCase(c, caseId);
  if (kase.status !== WAITING) throw repo.badState('Hồ sơ không ở trạng thái chờ phê duyệt.');
  const index = kase.stepIndex;
  const onBehalfOf = assertCanDecide(kase.flow, index, actor, { creatorIds: [kase.requesterId], division: kase.division, type: 'review_case' });
  const step = kase.flow[index];
  const approving = b.decision === 'APPROVE';
  if (!approving && !failAllowed(step, b.decision)) {
    throw new HttpError(409, 'NOT_ALLOWED', b.decision === 'REJECT' ? 'Bước này không cho từ chối, chỉ trả lại.' : 'Bước này không cho trả lại, chỉ từ chối.');
  }
  const reason = approving ? (b.reason || '').trim() : reasonOf(b.reason, 'Cần ghi lý do tối thiểu 10 ký tự.');
  let flow;
  let done = false;
  let note = reason;
  if (approving) {
    ({ flow, done } = advance(kase.flow, index, actor.id, onBehalfOf));
    if (done) {
      const exception = await sourceException(c, kase, b);
      note = [await holdBudget(c, actor, kase, b), exception, reason].filter(Boolean).join('\n');
    }
    await c.query('UPDATE review_cases SET flow = $2, step_index = $3, updated_at = now() WHERE id = $1', [caseId, JSON.stringify(flow), index + 1]);
  } else {
    // Ghi người xử lý vào bước để họ còn xem được hồ sơ.
    flow = kase.flow.map((s, i) => (i === index ? { ...s, actorId: actor.id, at: new Date().toISOString(), ...(onBehalfOf ? { onBehalfOf } : {}) } : s));
    await c.query('UPDATE review_cases SET flow = $2 WHERE id = $1', [caseId, JSON.stringify(flow)]);
    if (b.decision === 'RETURN') await repo.resetParts(c, kase, new Date());
  }
  await record(c, { type: 'review_case', id: caseId, step: step.role, actorId: actor.id, decision: b.decision, comment: note || null, onBehalfOf, kind: step.kind });
  await repo.log(c, actor.id, `APPROVAL_${b.decision}`, caseId, { round: kase.round, step: index + 1 });

  if (approving && !done) {
    await notifyStep(c, kase, flow[index + 1]);
    return WAITING;
  }
  const { status, title } = OUTCOMES[b.decision];
  await repo.setStatus(c, caseId, status);
  await repo.addMessage(c, caseId, { authorId: actor.id, body: [`${title}.`, note].filter(Boolean).join('\n'), visibility: 'SHARED' });
  await notify.toRequester(c, kase, title, [`${title}: ${kase.code}.`, note].filter(Boolean).join('\n'));
  return status;
}

module.exports = { FLOW_TYPE, decide, mode, preview, start };
