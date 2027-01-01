// Phê duyệt trên hệ thống: sau khi đạt rà soát, hồ sơ đi qua các bước cấu hình ở "Luồng phê duyệt".
const { assertValue } = require('./case-value');
const { activeRates, priceLine } = require('../catalog/index');
const { userProfile } = require('../identity/index');
const { MESSAGES, advance, assertCanDecide, confirmExternal, externalBlock, externalNote, setExternal, failAllowed, previewSteps, record, reviewSteps, roleStepHolders, startFlow, stepCount } = require('../workflow/index');
const { HttpError } = require('../../shared/http');
const { assertFresh } = require('../../shared/stale');
const { versionOf } = require('./version');
const notify = require('./notify');
const repo = require('./repo');
const uploads = require('./uploads');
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

// Không có bước phê duyệt nào áp dụng thì đi đường ký: đính bản ký, FAD xác nhận.
async function mode(c, docType, division, kase = null) {
  const scope = await scopeOf(c, division);
  const context = kase ? { ...scope, amount: await amountVnd(c, kase) } : scope;
  return (await stepCount(c, FLOW_TYPE[docType], context)) ? 'SYSTEM' : 'SIGNED';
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

const reviewPlan = async (c, docType, division) => reviewSteps(c, FLOW_TYPE[docType], await scopeOf(c, division));

// Luồng không có bước rà soát: hồ sơ đi thẳng tới phê duyệt, hoặc chờ ký.
async function skipReview(c, kase) {
  const system = await mode(c, kase.docType, kase.division, kase) === 'SYSTEM';
  await repo.setStatus(c, kase.id, system ? WAITING : 'DAT_YEU_CAU');
  if (system) await start(c, kase);
  else await c.query('UPDATE review_cases SET flow = NULL, step_index = 0 WHERE id = $1', [kase.id]);
}

async function preview(c, docType, division, requesterId) {
  const scope = await scopeOf(c, division);
  const approval = await mode(c, docType, division);
  return { approval, steps: approval === 'SYSTEM' ? await previewSteps(c, FLOW_TYPE[docType], scope, requesterId) : [] };
}

const assertSeen = async (c, kase, seen) => assertFresh(seen, versionOf(kase, await repo.filesOf(c, kase.id)));

async function decide(c, actor, caseId, b) {
  const kase = await repo.lockCase(c, caseId);
  await assertSeen(c, kase, b.revision);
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
    await assertValue(c, kase);
    ({ flow, done } = advance(kase.flow, index, actor.id, onBehalfOf));
    if (done) note = await finalNote(c, actor, kase, b, reason);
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
  return finish(c, actor, kase, b.decision, note);
}

// Bước cuối: giữ chỗ ngân sách, ngoại lệ tờ trình, rồi mới đến lý do.
async function finalNote(c, actor, kase, b, reason) {
  const exception = await sourceException(c, kase, b);
  return [await holdBudget(c, actor, kase, b), exception, reason].filter(Boolean).join('\n');
}

async function finish(c, actor, kase, decision, note) {
  const { status, title } = OUTCOMES[decision];
  await repo.setStatus(c, kase.id, status);
  await repo.addMessage(c, kase.id, { authorId: actor.id, body: [`${title}.`, note].filter(Boolean).join('\n'), visibility: 'SHARED' });
  await notify.toRequester(c, kase, title, [`${title}: ${kase.code}.`, note].filter(Boolean).join('\n'));
  return status;
}

async function openExternal(c, actor, caseId, phase, revision) {
  const kase = await repo.lockCase(c, caseId);
  await assertSeen(c, kase, revision);
  if (kase.status !== WAITING) throw repo.badState('Hồ sơ không ở trạng thái chờ phê duyệt.');
  const code = externalBlock(kase.flow, kase.stepIndex, actor, { creatorIds: [kase.requesterId], division: kase.division, phase });
  if (code) throw new HttpError(code.startsWith('FORBIDDEN') || ['SELF_APPROVAL', 'SAME_PERSON'].includes(code) ? 403 : 409, code, MESSAGES[code]);
  return kase;
}

// Ghi nhận bản đã ký ngoài hệ thống; bước chưa xong cho đến khi người thứ hai xác nhận.
async function recordExternal(c, actor, caseId, b, files) {
  const kase = await openExternal(c, actor, caseId, 'record', b.revision);
  if (new Date(`${b.signedDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày ký không được ở tương lai.');
  const before = new Set((await repo.filesOf(c, caseId)).map((f) => f.id));
  await uploads.saveSignedFiles(c, kase, files, actor.id);
  const saved = (await repo.filesOf(c, caseId)).filter((f) => !before.has(f.id)).map((f) => ({ id: f.id, name: f.name, sha256: f.sha256 }));
  const step = kase.flow[kase.stepIndex];
  const external = {
    signer: b.signer, signedDate: b.signedDate, documentNo: b.documentNo || null, reason: b.reason,
    files: saved, recordedBy: actor.id, recordedAt: new Date().toISOString(),
  };
  await c.query('UPDATE review_cases SET flow = $2, updated_at = now() WHERE id = $1', [caseId, JSON.stringify(setExternal(kase.flow, kase.stepIndex, external))]);
  await record(c, { type: 'review_case', id: caseId, step: step.role, actorId: actor.id, decision: 'EXTERNAL_RECORD', comment: externalNote(external), kind: step.kind });
  await repo.log(c, actor.id, 'EXTERNAL_RECORD', caseId, { round: kase.round, files: saved });
  for (const id of await roleStepHolders(c, { role: step.externalRole }, kase.division)) {
    if (id === actor.id || id === kase.requesterId) continue;
    await notify.enqueue(c, { to: await userProfile(c, id), kase, subject: 'Bằng chứng ký ngoài chờ xác nhận', body: `Hồ sơ ${kase.code}, bước "${step.name}" chờ xác nhận bằng chứng.` });
  }
}

async function decideExternal(c, actor, caseId, b) {
  const kase = await openExternal(c, actor, caseId, 'confirm', b.revision);
  const index = kase.stepIndex;
  const step = kase.flow[index];
  const confirming = b.decision === 'CONFIRM';
  const reason = confirming ? (b.reason || '').trim() : reasonOf(b.reason, 'Cần ghi lý do tối thiểu 10 ký tự.');
  let flow = setExternal(kase.flow, index, null);
  let done = false;
  let stepIndex = index;
  if (confirming) await assertValue(c, kase);
  if (confirming) ({ flow, done, stepIndex } = confirmExternal(kase.flow, index, actor.id));
  const note = [confirming ? externalNote(step.external) : null, done ? await finalNote(c, actor, kase, b, reason) : reason].filter(Boolean).join('\n');
  await c.query('UPDATE review_cases SET flow = $2, step_index = $3, updated_at = now() WHERE id = $1', [caseId, JSON.stringify(flow), stepIndex]);
  await record(c, { type: 'review_case', id: caseId, step: step.role, actorId: actor.id, decision: `EXTERNAL_${b.decision}`, comment: note || null, kind: step.kind });
  await repo.log(c, actor.id, `EXTERNAL_${b.decision}`, caseId, { round: kase.round, step: index + 1 });
  if (!confirming) return WAITING;
  if (!done) {
    await notifyStep(c, kase, flow[stepIndex]);
    return WAITING;
  }
  return finish(c, actor, kase, 'APPROVE', note);
}

module.exports = { FLOW_TYPE, decide, decideExternal, recordExternal, mode, preview, reviewPlan, skipReview, start };
