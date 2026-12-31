// Phiếu rà soát: nhận, phân công, kết luận.
const { HttpError } = require('../../shared/http');
const { userAccess, userProfile } = require('../identity/index');
const approval = require('./approval');
const notify = require('./notify');
const repo = require('./repo');
const { DOC_TYPES, PART_LABELS, RESULT_STATUS, STATUS_LABELS, aggregate, eligible, fileSet } = require('./rules');
const { renderTemplate } = require('./templates');

const { badState, forbidden, log } = repo;

// Khóa hồ sơ trước, rồi đọc lại phiếu.
async function lockPart(c, partId) {
  const found = (await c.query('SELECT case_id FROM review_parts WHERE id = $1', [partId])).rows[0];
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu rà soát.');
  const kase = await repo.lockCase(c, found.case_id);
  const parts = await repo.partsOf(c, [kase.id]);
  return { kase, parts, part: parts.find((p) => p.id === partId) };
}

function assertReviewer(user, kase, part) {
  if (kase.requesterId === user.id) throw forbidden('Không được rà soát hồ sơ của chính mình.');
  if (!eligible(user, part.part, kase.docType, part.roleCode)) throw forbidden('Vai trò của bạn không rà soát phiếu này.');
}

async function setAssignee(c, kase, part, userId) {
  await c.query(
    `UPDATE review_parts SET assignee_id = $2, status = CASE WHEN status = 'CHO_NHAN' THEN 'DANG_XEM' ELSE status END WHERE id = $1`,
    [part.id, userId],
  );
  if (kase.status === 'MOI_NHAN') await repo.setStatus(c, kase.id, 'DANG_REVIEW');
}

async function claim(c, actor, partId) {
  const { kase, part } = await lockPart(c, partId);
  assertReviewer(actor, kase, part);
  if (!['MOI_NHAN', 'DANG_REVIEW'].includes(kase.status) || part.status !== 'CHO_NHAN' || part.assigneeId) {
    throw badState('Phiếu không còn chờ nhận.');
  }
  await setAssignee(c, kase, part, actor.id);
  await log(c, actor.id, 'CLAIM', kase.id, { part: part.part });
}

async function assign(c, actor, partId, userId) {
  const { kase, part } = await lockPart(c, partId);
  if (kase.requesterId === actor.id) throw forbidden('Không điều phối hồ sơ của chính mình.');
  if (!['MOI_NHAN', 'DANG_REVIEW'].includes(kase.status) || !['CHO_NHAN', 'DANG_XEM'].includes(part.status)) throw badState();
  const target = await userAccess(c, userId);
  if (!target?.active || target.id === kase.requesterId || !eligible(target, part.part, kase.docType, part.roleCode)) {
    throw new HttpError(400, 'BAD_ASSIGNEE', 'Người này không đủ điều kiện rà soát phiếu.');
  }
  await setAssignee(c, kase, part, userId);
  await log(c, actor.id, 'ASSIGN', kase.id, { part: part.part, userId, previous: part.assigneeId });
  await notify.toReviewers(c, kase, [{ ...part, assigneeId: userId }], 'Bạn được phân công rà soát', `Hồ sơ ${kase.code}.`);
}

async function assignees(c, actor, partId) {
  const row = (await c.query('SELECT case_id, part, role_code FROM review_parts WHERE id = $1', [partId])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu rà soát.');
  const kase = await repo.getCase(c, row.case_id);
  if (kase.requesterId === actor.id) throw forbidden();
  return (await notify.eligibleUsers(c, kase, row.part, row.role_code)).map((u) => ({ id: u.id, fullName: u.fullName }));
}

// Mẫu được chọn phải đang dùng và hợp kết quả, loại hồ sơ. Không chọn thì lấy mẫu mặc định.
async function pickTemplate(c, templateId, result, docType) {
  const r = await c.query(
    `SELECT id, subject, body FROM review_templates
     WHERE active AND result = $1 AND (doc_type IS NULL OR doc_type = $2) AND ($3::int IS NULL OR id = $3)
     ORDER BY doc_type NULLS LAST, id LIMIT 1`,
    [result, docType, templateId || null],
  );
  if (r.rows[0]) return r.rows[0];
  if (templateId) throw new HttpError(400, 'BAD_TEMPLATE', 'Mẫu thư không dùng được cho kết quả này.');
  return { id: null, subject: 'Kết quả rà soát {{Ma_Ho_So}}', body: '{{Tom_Tat_Nhan_Xet}}' };
}

async function chosenFiles(c, kase, fileIds) {
  const files = await repo.filesOf(c, kase.id);
  const picked = [...new Set(fileIds)].map((id) => files.find((f) => f.id === id));
  if (picked.some((f) => !f)) throw new HttpError(400, 'BAD_FILE', 'Tệp trả về không thuộc hồ sơ.');
  return { files, picked };
}

function templateVars(kase, requester, status, summary, fileNames) {
  return {
    Ma_Ho_So: kase.code,
    Ten_Nguoi_Gui: requester?.fullName || '',
    Loai_Ho_So: DOC_TYPES.find((d) => d.code === kase.docType)?.label || '',
    Trang_Thai_Review: STATUS_LABELS[status],
    Phien_Ban: `v${kase.round}.0`,
    Tom_Tat_Nhan_Xet: summary || '(không có)',
    Ten_File_Da_Review: fileNames.join(', ') || '(không có)',
  };
}

const summaryLine = (part, reason) => `- ${PART_LABELS[part]}: ${reason || 'Đạt'}`;

// Người này có tệp góp ý của vòng hiện tại lưu sau dòng tóm tắt gần nhất.
async function needsSummary(c, kase, userId) {
  const r = await c.query(
    `SELECT 1 FROM review_files f WHERE f.case_id = $1 AND f.uploaded_by = $2 AND f.kind = 'REVIEWER' AND f.round = $3 AND f.deleted_at IS NULL
       AND f.created_at > COALESCE((SELECT max(m.created_at) FROM review_messages m WHERE m.case_id = $1 AND m.author_id = $2 AND m.kind = 'SUMMARY'), '-infinity')
     LIMIT 1`,
    [kase.id, userId, kase.round],
  );
  return r.rowCount > 0;
}

// round: undefined khi chỉ xem trước.
function checkDecision(user, kase, part, round) {
  assertReviewer(user, kase, part);
  if (part.assigneeId !== user.id) throw forbidden('Bạn không được phân công phiếu này.');
  if (round !== undefined && round !== kase.round) {
    throw new HttpError(409, 'STALE_ROUND', 'Hồ sơ đã có bản mới, vui lòng xem lại trước khi kết luận.');
  }
  if (kase.status !== 'DANG_REVIEW' || part.status !== 'DANG_XEM') throw badState('Phiếu không ở trạng thái chờ kết luận.');
}

async function preview(c, actor, partId, b) {
  const { kase, part } = await lockPart(c, partId);
  checkDecision(actor, kase, part);
  const { picked } = await chosenFiles(c, kase, b.fileIds);
  const template = await pickTemplate(c, b.templateId, b.result, kase.docType);
  const system = b.result === 'DAT' && await approval.mode(c, kase.docType, kase.division, kase) === 'SYSTEM';
  const vars = templateVars(kase, await userProfile(c, kase.requesterId), system ? 'CHO_DUYET' : RESULT_STATUS[b.result],
    summaryLine(part.part, b.reason), picked.map((f) => f.name));
  return { subject: renderTemplate(template.subject, vars), body: renderTemplate(template.body, vars) };
}

// Phát hành kết quả hợp nhất: một thư, kèm chia sẻ tệp trả về (QT03-BR-06).
async function release(c, kase, status) {
  if (status === 'TU_CHOI') await repo.closeParts(c, kase.id);
  const system = status === 'DAT_YEU_CAU' && await approval.mode(c, kase.docType, kase.division, kase) === 'SYSTEM';
  const final = system ? 'CHO_DUYET' : status;
  await repo.setStatus(c, kase.id, final);
  if (system) await approval.start(c, kase);
  else if (status === 'DAT_YEU_CAU') await c.query('UPDATE review_cases SET flow = NULL, step_index = 0 WHERE id = $1', [kase.id]);
  const decisions = (await c.query(
    `UPDATE review_decisions SET published = true WHERE case_id = $1 AND valid
     RETURNING id, part, result, reason, file_ids, template_id`,
    [kase.id],
  )).rows.sort((a, b) => a.id - b.id);
  const fileIds = decisions.flatMap((d) => d.file_ids);
  await c.query('UPDATE review_files SET visibility = $2 WHERE case_id = $1 AND id = ANY($3)', [kase.id, 'SHARED', fileIds]);
  const result = Object.keys(RESULT_STATUS).find((k) => RESULT_STATUS[k] === status);
  const matching = decisions.filter((d) => d.result === result);
  const templateId = matching.map((d) => d.template_id).filter(Boolean).pop();
  // Mẫu đã chọn có thể vừa bị tắt, khi đó dùng mẫu mặc định.
  const still = templateId && (await c.query('SELECT 1 FROM review_templates WHERE id = $1 AND active', [templateId])).rowCount;
  const template = await pickTemplate(c, still ? templateId : null, result, kase.docType);
  const names = (await repo.filesOf(c, kase.id)).filter((f) => fileIds.includes(f.id)).map((f) => f.name);
  const summary = (status === 'DAT_YEU_CAU' ? decisions : matching).map((d) => summaryLine(d.part, d.reason)).join('\n');
  const requester = await userProfile(c, kase.requesterId);
  const vars = templateVars(kase, requester, final, summary, names);
  const subject = renderTemplate(template.subject, vars);
  let next = '';
  if (system) next = '\n\nBước tiếp theo: hồ sơ chuyển sang phê duyệt trên cổng, bạn không cần trình ký.';
  else if (status === 'DAT_YEU_CAU') next = '\n\nBước tiếp theo: trình ký, sau đó đính bản đã ký lên cổng để FAD xác nhận.';
  const body = renderTemplate(template.body, vars) + next;
  await notify.enqueue(c, { to: requester, kase, subject, body });
  if (status === 'TU_CHOI') {
    for (const u of await notify.coordinators(c, kase)) await notify.enqueue(c, { to: u, kase, subject, body });
  }
  return final;
}

async function decide(c, actor, partId, b) {
  const { kase, parts, part } = await lockPart(c, partId);
  checkDecision(actor, kase, part, b.round);
  const reason = (b.reason || '').trim();
  if (b.result !== 'DAT' && reason.length < 10) {
    throw new HttpError(400, 'REASON_REQUIRED', 'Cần ghi lý do tối thiểu 10 ký tự.');
  }
  const { files } = await chosenFiles(c, kase, b.fileIds);
  const template = await pickTemplate(c, b.templateId, b.result, kase.docType);
  // Tệp lưu thẳng từ Office chưa có tóm tắt: ghi trước khi kết luận.
  const summary = (b.summary || '').trim();
  if (summary) await repo.addMessage(c, kase.id, { authorId: actor.id, body: summary, visibility: 'INTERNAL', kind: 'SUMMARY' });
  else if (await needsSummary(c, kase, actor.id)) {
    throw new HttpError(400, 'SUMMARY_REQUIRED', 'Ghi một dòng tóm tắt đã sửa gì trong tệp bạn vừa lưu.');
  }
  await c.query(
    `INSERT INTO review_decisions (case_id, part_id, part, round, result, reason, file_hashes, file_ids, template_id, decided_by, started_at, decided_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [kase.id, part.id, part.part, kase.round, b.result, reason || null, fileSet(files, kase.round).map((f) => f.sha256),
      [...new Set(b.fileIds)], template.id, actor.id, part.startedAt, new Date()],
  );
  await c.query('UPDATE review_parts SET status = $2 WHERE id = $1', [part.id, b.result]);
  let status = aggregate(parts.map((p) => (p.id === part.id ? b.result : p.status)));
  await log(c, actor.id, 'DECISION', kase.id, { part: part.part, round: kase.round, result: b.result });
  if (status !== 'DANG_REVIEW') {
    status = await release(c, kase, status);
    await log(c, actor.id, 'RESULT', kase.id, { status, round: kase.round });
  }
  return status;
}

module.exports = { assign, assignees, claim, decide, needsSummary, preview };
