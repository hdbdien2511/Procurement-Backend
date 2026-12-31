// Đọc, ghi các bảng review_* dùng chung trong module.
const { HttpError } = require('../../shared/http');
const { audit } = require('../audit/index');
const { OPEN_PARTS } = require('./rules');
const settings = require('./settings');
const { addBusinessHours } = require('./sla');

const { holidays, slaHours } = settings;

const CASE = `SELECT k.id, k.code, k.doc_type AS "docType", k.title, k.status, k.round, k.urgent, k.urgent_reason AS "urgentReason",
    to_char(k.needed_by, 'YYYY-MM-DD') AS "neededBy", k.pr_code AS "prCode", k.budget_code AS "budgetCode",
    k.amount::float8 AS amount, k.currency, k.contract_kind AS "contractKind", k.contract_kind_by AS "contractKindBy", k.supplier_name AS "supplierName", k.requester_id AS "requesterId",
    k.division, k.channel, k.merged_into AS "mergedInto", k.source_case_id AS "sourceCaseId", k.waiting_since AS "waitingSince", k.reminded_at AS "remindedAt",
    k.cancel_warned_at AS "cancelWarnedAt", k.flow, k.step_index AS "stepIndex", k.created_at AS "createdAt", k.updated_at AS "updatedAt", k.baseline_file_id AS "baselineFileId", k.summary,
    k.signed_by AS "signedBy", to_char(k.signed_date, 'YYYY-MM-DD') AS "signedDate", k.document_no AS "documentNo",
    k.signed_amount::float8 AS "signedAmount", k.confirmed_at AS "confirmedAt",
    (SELECT v.full_name FROM public_users v WHERE v.id = k.confirmed_by) AS "confirmedByName",
    (SELECT count(*)::int FROM review_files s WHERE s.case_id = k.id AND s.kind = 'SIGNED' AND s.round = k.round AND s.deleted_at IS NULL) AS "signedFiles",
    (SELECT count(*)::int FROM review_files s WHERE s.case_id = k.id AND s.kind = 'SIGNED' AND s.round = k.round AND s.deleted_at IS NULL AND s.uploaded_by = k.requester_id) AS "requesterSigned",
    u.full_name AS "requesterName"
  FROM review_cases k JOIN public_users u ON u.id = k.requester_id`;

const notFound = () => new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ.');

async function getCase(c, id) {
  const row = (await c.query(`${CASE} WHERE k.id = $1`, [id])).rows[0];
  if (!row) throw notFound();
  return row;
}

// Tờ trình nguồn của hợp đồng; đã gộp thì lấy hồ sơ nhận gộp.
async function sourceOf(c, kase) {
  if (!kase.sourceCaseId) return null;
  let source = await getCase(c, kase.sourceCaseId);
  while (source.status === 'DA_GOP' && source.mergedInto) source = await getCase(c, source.mergedInto);
  return source;
}

// Mọi thao tác ghi khóa dòng hồ sơ trước để tuần tự hóa kết luận, phiên bản và gộp.
async function lockCase(c, id) {
  const r = await c.query('SELECT id FROM review_cases WHERE id = $1 FOR UPDATE', [id]);
  if (!r.rowCount) throw notFound();
  return getCase(c, id);
}

const PART = `SELECT p.id, p.case_id AS "caseId", p.part, p.status, p.assignee_id AS "assigneeId", p.role_code AS "roleCode", p.sla_hours AS "slaHours", p.started_at AS "startedAt",
    p.due_at AS "dueAt", p.warned_at AS "warnedAt", p.overdue_at AS "overdueAt", p.baseline_confirmed AS "baselineConfirmed", u.full_name AS "assigneeName"
  FROM review_parts p LEFT JOIN public_users u ON u.id = p.assignee_id`;

async function partsOf(c, caseIds) {
  return (await c.query(`${PART} WHERE p.case_id = ANY($1) ORDER BY p.case_id, p.part`, [caseIds])).rows;
}

async function filesOf(c, caseId) {
  const r = await c.query(
    `SELECT f.id, f.case_id AS "caseId", f.name, f.round, f.seq, f.kind, f.sha256, f.size, f.mime, f.object_key AS "objectKey",
            f.scan_status AS "scanStatus", f.uploaded_by AS "uploadedBy", u.full_name AS "uploadedByName", f.channel,
            f.visibility, f.stale, f.related, f.created_at AS "createdAt"
     FROM review_files f LEFT JOIN public_users u ON u.id = f.uploaded_by WHERE f.case_id = $1 AND f.deleted_at IS NULL ORDER BY f.id`,
    [caseId],
  );
  return r.rows;
}

async function decisionRefs(c, caseId) {
  return (await c.query('SELECT round, valid, file_ids AS "fileIds" FROM review_decisions WHERE case_id = $1', [caseId])).rows;
}

const dueFor = (docType, now, hours) => addBusinessHours(now, hours || slaHours(docType), holidays());

// step: bước rà soát trong luồng {role, slaDays, userId}; phiếu có người chỉ định thì giao luôn.
async function insertPart(c, caseId, part, docType, now, step = null) {
  await settings.refresh(c);
  const hours = step?.slaDays ? step.slaDays * 8 : slaHours(docType);
  await c.query(
    `INSERT INTO review_parts (case_id, part, started_at, due_at, role_code, sla_hours, assignee_id, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [caseId, part, now, dueFor(docType, now, hours), step?.role || null, hours, step?.userId || null, step?.userId ? 'DANG_XEM' : 'CHO_NHAN'],
  );
}

// Bản chốt và các xác nhận theo nó hết hiệu lực.
async function clearBaseline(c, caseId) {
  await c.query('UPDATE review_cases SET baseline_file_id = NULL, baseline_by = NULL, baseline_at = NULL WHERE id = $1', [caseId]);
  await c.query('UPDATE review_parts SET baseline_confirmed = false WHERE case_id = $1', [caseId]);
}

// Vòng mới hoặc mở lại: kết luận cũ hết hiệu lực, phiếu quay về chờ, hạn tính lại.
async function resetParts(c, kase, now) {
  await clearBaseline(c, kase.id);
  await c.query('UPDATE review_decisions SET valid = false WHERE case_id = $1 AND valid', [kase.id]);
  if (!kase.docType) return;
  await settings.refresh(c);
  for (const p of await partsOf(c, [kase.id])) {
    await c.query(
      `UPDATE review_parts SET status = CASE WHEN assignee_id IS NULL THEN 'CHO_NHAN' ELSE 'DANG_XEM' END,
         started_at = $2, due_at = $3, warned_at = NULL, overdue_at = NULL WHERE id = $1`,
      [p.id, now, dueFor(kase.docType, now, p.slaHours)],
    );
  }
}

async function closeParts(c, caseId) {
  await c.query('UPDATE review_parts SET status = $2 WHERE case_id = $1 AND status = ANY($3)', [caseId, 'DA_DONG', OPEN_PARTS]);
}

async function setStatus(c, caseId, status) {
  await c.query(
    `UPDATE review_cases SET status = $2::text, updated_at = now(), reminded_at = NULL, cancel_warned_at = NULL,
       waiting_since = CASE WHEN $2::text IN ('CHO_BO_SUNG','CHO_VENDOR') THEN now() ELSE NULL END WHERE id = $1`,
    [caseId, status],
  );
}

async function addMessage(c, caseId, { channel = 'PORTAL', authorId = null, body, visibility, messageId = null, inReplyTo = null, parentId = null, status = 'NOTE', kind = 'CHAT', mentions = [] }) {
  await c.query(
    `INSERT INTO review_messages (case_id, channel, author_id, body, visibility, message_id, in_reply_to, parent_id, status, kind, mentions)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [caseId, channel, authorId, body, visibility, messageId, inReplyTo, parentId, status, kind, mentions],
  );
}

// QT03-BR-12. Không ghi nội dung trao đổi vào nhật ký chung.
const log = (c, actorId, action, caseId, after = null) => audit(c, actorId, `REVIEW_${action}`, 'review_case', caseId, null, after);

const forbidden = (message = 'Bạn không có quyền với hồ sơ này.') => new HttpError(403, 'FORBIDDEN_CASE', message);
const badState = (message = 'Trạng thái hồ sơ không cho phép thao tác này.') => new HttpError(409, 'BAD_STATE', message);

module.exports = {
  CASE, addMessage, badState, clearBaseline, closeParts, decisionRefs, filesOf, forbidden, getCase, sourceOf, holidays, insertPart, lockCase, log, partsOf,
  dueFor, resetParts, setStatus, slaHours,
};
