// Sau khi đạt rà soát: chốt bản thống nhất (10.1), kiểm cổng chặn (10.3), trình duyệt (P-13), rút trình (P-17).
const { assertValue } = require('./case-value');
const { getObject } = require('../../shared/storage');
const { userProfile } = require('../identity/index');
const { HttpError } = require('../../shared/http');
const { assertFresh } = require('../../shared/stale');
const { versionOf } = require('./version');
const approval = require('./approval');
const notify = require('./notify');
const repo = require('./repo');
const { buildSummary } = require('./summary');
const { CONTRACT_DOCS, PART_LABELS, blocksSigning } = require('./rules');

const { badState, forbidden, log } = repo;
// Chốt bản được khi đã đạt, hoặc đang chờ bổ sung mà còn thương lượng.
const BASELINE_STATUSES = ['CHO_CHOT', 'CHO_BO_SUNG'];

const needsBaseline = (kase) => CONTRACT_DOCS.includes(kase.docType);
const isOwner = (actor, kase) => actor.id === kase.requesterId;
const isCoordinator = (actor, kase) => actor.permissions.includes('review.coordinate') && !isOwner(actor, kase);
const leads = (actor, kase) => isOwner(actor, kase) || isCoordinator(actor, kase);
// Tệp người đề xuất nhìn thấy, dùng làm bản thống nhất được.
const usable = (f) => f.kind !== 'SIGNED' && f.scanStatus !== 'INFECTED' && (f.kind === 'REQUESTER' || f.visibility === 'SHARED');

async function lockFor(c, actor, caseId, statuses, message) {
  const kase = await repo.lockCase(c, caseId);
  if (!leads(actor, kase)) throw forbidden('Chỉ người đề xuất hoặc điều phối thực hiện được.');
  if (!statuses.includes(kase.status)) throw badState(message);
  return kase;
}

// Bản đã được kết luận thì không phải xác nhận lại; bản khác thì từng phần xác nhận.
async function setBaseline(c, actor, caseId, fileId) {
  const kase = await lockFor(c, actor, caseId, BASELINE_STATUSES, 'Chỉ chốt bản khi hồ sơ đã rà soát xong.');
  const file = (await repo.filesOf(c, caseId)).find((f) => f.id === fileId);
  if (!file || !usable(file)) throw new HttpError(400, 'BAD_FILE', 'Tệp này không dùng làm bản thống nhất được.');
  const concluded = (await c.query(
    'SELECT 1 FROM review_decisions WHERE case_id = $1 AND valid AND $2 = ANY(file_hashes) LIMIT 1', [caseId, file.sha256],
  )).rowCount > 0;
  await c.query('UPDATE review_cases SET baseline_file_id = $2, baseline_by = $3, baseline_at = now(), updated_at = now() WHERE id = $1', [caseId, fileId, actor.id]);
  await c.query('UPDATE review_parts SET baseline_confirmed = $2 WHERE case_id = $1', [caseId, concluded]);
  await log(c, actor.id, 'BASELINE', caseId, { fileId, name: file.name, sha256: file.sha256 });
  if (!concluded) {
    await notify.toReviewers(c, kase, await repo.partsOf(c, [caseId]), 'Xác nhận bản hợp nhất',
      `Hồ sơ ${kase.code} đã chốt bản "${file.name}", chờ bạn xác nhận.`);
  }
}

async function lockOwnPart(c, actor, partId) {
  const found = (await c.query('SELECT case_id FROM review_parts WHERE id = $1', [partId])).rows[0];
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu rà soát.');
  const kase = await repo.lockCase(c, found.case_id);
  const part = (await repo.partsOf(c, [kase.id])).find((p) => p.id === partId);
  if (part.assigneeId !== actor.id || isOwner(actor, kase)) throw forbidden('Bạn không được phân công phiếu này.');
  if (!BASELINE_STATUSES.includes(kase.status) || part.status !== 'DAT') throw badState();
  return { kase, part };
}

async function confirmBaseline(c, actor, partId, revision) {
  const { kase, part } = await lockOwnPart(c, actor, partId);
  assertFresh(revision, versionOf(kase, await repo.filesOf(c, kase.id)));
  if (!kase.baselineFileId) throw badState('Hồ sơ chưa chốt bản.');
  await c.query('UPDATE review_parts SET baseline_confirmed = true WHERE id = $1', [partId]);
  await log(c, actor.id, 'BASELINE_CONFIRM', kase.id, { part: part.part });
  await notify.toRequester(c, kase, 'Đã xác nhận bản hợp nhất', `${PART_LABELS[part.part]} đã xác nhận bản của hồ sơ ${kase.code}.`);
}

// Người rà soát không đồng ý bản chốt: mở lại phiếu của mình.
async function reopenPart(c, actor, partId, reason) {
  const { kase, part } = await lockOwnPart(c, actor, partId);
  await c.query('UPDATE review_decisions SET valid = false WHERE case_id = $1 AND part_id = $2 AND valid', [kase.id, partId]);
  const due = repo.dueFor(kase.docType, new Date(), part.slaHours);
  await c.query(
    `UPDATE review_parts SET status = 'DANG_XEM', baseline_confirmed = false, started_at = now(), due_at = $2, warned_at = NULL, overdue_at = NULL WHERE id = $1`,
    [partId, due],
  );
  await repo.clearBaseline(c, kase.id);
  await repo.setStatus(c, kase.id, 'DANG_REVIEW');
  await repo.addMessage(c, kase.id, { authorId: actor.id, body: `Mở lại phiếu ${PART_LABELS[part.part]}: ${reason}`, visibility: 'SHARED', status: 'OPEN' });
  await log(c, actor.id, 'PART_REOPEN', kase.id, { part: part.part });
  await notify.toRequester(c, kase, 'Phiếu rà soát được mở lại', `Hồ sơ ${kase.code}: ${PART_LABELS[part.part]} mở lại phiếu. Lý do: ${reason}`);
}

const openThreads = async (c, caseId) => (await c.query(
  `SELECT count(*)::int AS n FROM review_messages WHERE case_id = $1 AND parent_id IS NULL AND status = 'OPEN'`, [caseId],
)).rows[0].n;

// Cổng chặn trước khi trình duyệt. overridable: điều phối được vượt, ghi lý do (P-16).
function blockers({ kase, parts, open, source }) {
  const out = [];
  if (parts.some((p) => p.status !== 'DAT')) out.push({ code: 'PARTS', text: 'Còn phần rà soát chưa đạt.' });
  if (needsBaseline(kase) && !kase.baselineFileId) out.push({ code: 'BASELINE', text: 'Chưa chốt bản thống nhất.' });
  else if (needsBaseline(kase)) {
    const waiting = parts.filter((p) => !p.baselineConfirmed).map((p) => PART_LABELS[p.part]);
    if (waiting.length) out.push({ code: 'CONFIRM', text: `Chờ xác nhận bản hợp nhất: ${waiting.join(', ')}.` });
  }
  if (open) out.push({ code: 'THREADS', text: `Còn ${open} trao đổi "Cần xử lý".`, overridable: true });
  if (kase.docType !== 'TO_TRINH' && blocksSigning(source)) out.push({ code: 'SOURCE', text: `Tờ trình ${source.code} chưa được duyệt.` });
  return out;
}

async function submit(c, actor, caseId, overrideReason) {
  const kase = await lockFor(c, actor, caseId, ['CHO_CHOT'], 'Hồ sơ không ở trạng thái chờ trình duyệt.');
  await assertValue(c, kase);
  const parts = await repo.partsOf(c, [caseId]);
  const found = blockers({ kase, parts, open: await openThreads(c, caseId), source: await repo.sourceOf(c, kase) });
  const hard = found.filter((b) => !b.overridable);
  if (hard.length) throw new HttpError(409, 'GATE', hard.map((b) => b.text).join(' '));
  const reason = (overrideReason || '').trim();
  if (found.length) {
    if (!isCoordinator(actor, kase)) throw new HttpError(409, 'GATE', `${found[0].text} Xử lý hết trước khi trình, hoặc nhờ điều phối.`);
    if (reason.length < 10) throw new HttpError(400, 'REASON_REQUIRED', 'Cần ghi lý do tối thiểu 10 ký tự để vượt trao đổi còn mở.');
    await repo.addMessage(c, caseId, { authorId: actor.id, body: `Trình duyệt khi còn trao đổi mở: ${reason}`, visibility: 'SHARED' });
  }
  const summary = await buildSummary(c, kase, parts, found.length ? reason : null, getObject);
  await c.query('UPDATE review_cases SET summary = $2 WHERE id = $1', [caseId, JSON.stringify(summary)]);
  const system = await approval.mode(c, kase.docType, kase.division, kase) === 'SYSTEM';
  const status = system ? 'CHO_DUYET' : 'DAT_YEU_CAU';
  await repo.setStatus(c, caseId, status);
  if (system) await approval.start(c, kase);
  else await c.query('UPDATE review_cases SET flow = NULL, step_index = 0 WHERE id = $1', [caseId]);
  await log(c, actor.id, 'SUBMIT_APPROVAL', caseId, { round: kase.round, override: found.length ? reason : null });
  if (!isOwner(actor, kase)) await notify.toRequester(c, kase, 'Hồ sơ đã trình duyệt', `Điều phối đã trình duyệt hồ sơ ${kase.code}.`);
  return status;
}

// Rút trình duyệt khi có thay đổi: các bước đã duyệt hết hiệu lực.
async function recall(c, actor, caseId, reason) {
  const kase = await repo.lockCase(c, caseId);
  if (!isOwner(actor, kase)) throw forbidden('Chỉ người đề xuất rút trình duyệt được.');
  if (!['CHO_DUYET', 'DAT_YEU_CAU'].includes(kase.status)) throw badState('Hồ sơ không đang trình duyệt.');
  if (!(await repo.partsOf(c, [caseId])).length) throw badState('Hồ sơ không qua bước rà soát, dùng Rút hồ sơ.');
  await c.query('UPDATE review_cases SET flow = NULL, step_index = 0, summary = NULL WHERE id = $1', [caseId]);
  await repo.setStatus(c, caseId, 'CHO_CHOT');
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `Rút trình duyệt: ${reason}`, visibility: 'SHARED' });
  await log(c, actor.id, 'RECALL', caseId, { from: kase.status });
  for (const u of await notify.coordinators(c, kase)) {
    await notify.enqueue(c, { to: u, kase, subject: 'Hồ sơ đã rút trình duyệt', body: `${(await userProfile(c, actor.id)).fullName} rút trình hồ sơ ${kase.code}. Lý do: ${reason}` });
  }
}

module.exports = { BASELINE_STATUSES, blockers, confirmBaseline, isCoordinator, leads, needsBaseline, recall, reopenPart, setBaseline, submit, usable };
