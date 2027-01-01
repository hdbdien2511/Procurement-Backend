// Dữ liệu hiển thị, lọc theo quyền trên từng hồ sơ (QT03-BR-07).
const { costCodesFor } = require('../catalog/index');
const { valueGap } = require('./case-value');
const { describeFlow, evaluate, externalBlock, externalInfo, failAllowed, history } = require('../workflow/index');
const approval = require('./approval');
const { closingView } = require('./closing-view');
const discussion = require('./discussion');
const { needsSummary } = require('./parts');
const { pool } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const repo = require('./repo');
const { versionOf } = require('./version');
const { OPEN_PARTS, OPEN_STATUSES, REQUIRED_PARTS, eligible, relation, versionLabel, canRemoveFile, canEditInWord, canMoveFile, TALK_STATUSES, awaitsFinalCopy, signingOpen, blocksSigning, CONFIRM, SUBMIT } = require('./rules');
const { businessHoursBetween } = require('./sla');

const PART_COUNT = new Set(Object.values(REQUIRED_PARTS).flat()).size;
const activeCase = (k) => k.status === 'MOI_NHAN' || k.status === 'DANG_REVIEW';
const overdue = (k, p, now) => activeCase(k) && OPEN_PARTS.includes(p.status) && p.dueAt < now;

// Người duyệt: đang giữ bước hiện tại, hoặc đã xử lý một bước trước đó.
function relate(user, kase, parts) {
  const rel = relation(user, kase.requesterId, kase.docType, parts, kase.status);
  const flow = rel.isRequester ? null : kase.flow;
  const canApprove = Boolean(flow) && kase.status === 'CHO_DUYET'
    && !evaluate(flow, kase.stepIndex, user, { creatorIds: [kase.requesterId], division: kase.division, type: 'review_case' }).code;
  const acted = Boolean(flow?.some((s) => s.actorId === user.id || s.onBehalfOf === user.id));
  const external = (phase) => Boolean(flow) && kase.status === 'CHO_DUYET'
    && !externalBlock(flow, kase.stepIndex, user, { creatorIds: [kase.requesterId], division: kase.division, phase });
  const canRecord = external('record');
  const canConfirm = external('confirm');
  return { ...rel, canApprove, canRecord, canConfirm, canView: rel.canView || canApprove || canRecord || canConfirm || acted };
}

function partFlags(user, kase, part, rel) {
  const able = !rel.isRequester && eligible(user, part.part, kase.docType, part.roleCode);
  return {
    canClaim: able && activeCase(kase) && part.status === 'CHO_NHAN' && !part.assigneeId,
    canAssign: rel.coordinator && activeCase(kase) && OPEN_PARTS.includes(part.status),
    canDecide: able && part.assigneeId === user.id && kase.status === 'DANG_REVIEW' && part.status === 'DANG_XEM',
  };
}

// Người đề xuất không thấy kết quả từng phiếu khi đang rà soát.
const shownStatus = (kase, part, rel) => (rel.isRequester && kase.status === 'DANG_REVIEW' ? 'DANG_XEM' : part.status);

function summary(user, kase, parts, rel, now) {
  const open = activeCase(kase) ? parts.filter((p) => OPEN_PARTS.includes(p.status)) : [];
  const flags = parts.map((p) => partFlags(user, kase, p, rel));
  const needsMyAction = (rel.isRequester && kase.status === 'CHO_BO_SUNG')
    || (rel.coordinator && kase.status === 'MOI_NHAN' && !kase.docType)
    || rel.canApprove || rel.canConfirm
    || (rel.isRequester && kase.status === 'CHO_CHOT')
    || (kase.baselineFileId && ['CHO_CHOT', 'CHO_BO_SUNG'].includes(kase.status)
      && parts.some((p) => p.assigneeId === user.id && p.status === 'DAT' && !p.baselineConfirmed))
    || (kase.status === 'DAT_YEU_CAU' && ((rel.isRequester && !kase.signedFiles) || (rel.confirmer && kase.signedFiles > 0)))
    || (awaitsFinalCopy(kase) && ((rel.isRequester && !kase.requesterSigned) || (rel.confirmer && kase.requesterSigned > 0)))
    || flags.some((f) => f.canClaim || f.canDecide);
  return {
    id: kase.id, code: kase.code, docType: kase.docType, title: kase.title, status: kase.status, round: kase.round,
    urgent: kase.urgent, channel: kase.channel, requesterId: kase.requesterId, requesterName: kase.requesterName,
    division: kase.division, createdAt: kase.createdAt, updatedAt: kase.updatedAt,
    dueAt: open.length ? new Date(Math.min(...open.map((p) => p.dueAt.getTime()))) : null,
    overdue: open.some((p) => p.dueAt < now),
    needsMyAction,
    signedFiles: kase.signedFiles,
    parts: parts.map((p) => ({ part: p.part, status: shownStatus(kase, p, rel), assigneeName: p.assigneeName })),
  };
}

// Hàng chờ: điều phối thấy mọi hồ sơ đang mở; người rà soát thấy phiếu mình nhận được.
function inQueue(user, kase, parts, rel) {
  if (rel.isRequester) return false;
  if (kase.status === 'DAT_YEU_CAU') return rel.confirmer;
  if (kase.status === 'DA_KY_DUYET') return awaitsFinalCopy(kase) && rel.confirmer && kase.requesterSigned > 0;
  if (kase.status === 'CHO_DUYET') return rel.canApprove || rel.canRecord || rel.canConfirm || rel.coordinator;
  if (rel.coordinator) return true;
  return parts.some((p) => eligible(user, p.part, kase.docType, p.roleCode)
    && (p.assigneeId === user.id || (!p.assigneeId && p.status === 'CHO_NHAN')));
}

async function listCases(user, { scope, status, docType }) {
  if (scope === 'all' && !user.permissions.some((p) => p === 'review.coordinate' || p === 'review.audit')) {
    throw repo.forbidden('Chỉ điều phối và kiểm toán xem được tất cả hồ sơ.');
  }
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };
  if (scope === 'mine') add('k.requester_id = ?', user.id);
  const waiting = CONFIRM.some((p) => user.permissions.includes(p)) ? ['DAT_YEU_CAU', 'DA_KY_DUYET'] : [];
  if (['review_case.approve', 'review.coordinate'].some((p) => user.permissions.includes(p))) waiting.push('CHO_DUYET');
  if (scope === 'queue') add('k.status = ANY(?)', [...OPEN_STATUSES, ...waiting]);
  if (status) add('k.status = ?', status);
  if (docType) add('k.doc_type = ?', docType);
  const cases = (await pool.query(
    `${repo.CASE} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY k.id DESC LIMIT 1000`, params,
  )).rows;
  const parts = cases.length ? await repo.partsOf(pool, cases.map((k) => k.id)) : [];
  const byCase = new Map();
  for (const p of parts) byCase.set(p.caseId, [...(byCase.get(p.caseId) || []), p]);
  const now = new Date();
  return cases.flatMap((k) => {
    const own = byCase.get(k.id) || [];
    const rel = relate(user, k, own);
    if (scope === 'queue' && !inQueue(user, k, own, rel)) return [];
    return [summary(user, k, own, rel, now)];
  });
}

const canSee = (rel, f) => !rel.isRequester || f.kind === 'REQUESTER' || f.visibility === 'SHARED';

async function access(user, caseId) {
  const kase = await repo.getCase(pool, caseId);
  const parts = await repo.partsOf(pool, [caseId]);
  const rel = relate(user, kase, parts);
  if (!rel.canView) throw repo.forbidden();
  return { kase, parts, rel };
}

async function caseDetail(user, caseId) {
  const { kase, parts, rel } = await access(user, caseId);
  const now = new Date();
  const source = await repo.sourceOf(pool, kase);
  const files = await repo.filesOf(pool, caseId);
  const decisions = (await pool.query(
    `SELECT d.part, d.round, d.result, d.reason, u.full_name AS "byName", d.decided_at AS at, d.valid, d.published
     FROM review_decisions d JOIN public_users u ON u.id = d.decided_by WHERE d.case_id = $1 ORDER BY d.id`,
    [caseId],
  )).rows;
  const messages = (await pool.query(
    `SELECT m.id, m.channel, u.full_name AS "authorName", m.author_id AS "authorId", m.body, m.visibility, m.created_at AS "createdAt",
            m.parent_id AS "parentId", m.status, m.kind, r.full_name AS "resolvedByName",
            (SELECT array_agg(v.full_name) FROM public_users v WHERE v.id = ANY(m.mentions)) AS "mentionNames"
     FROM review_messages m LEFT JOIN public_users u ON u.id = m.author_id LEFT JOIN public_users r ON r.id = m.resolved_by
     WHERE m.case_id = $1 ORDER BY m.id`,
    [caseId],
  )).rows;
  const open = OPEN_STATUSES.includes(kase.status);
  const talking = TALK_STATUSES.includes(kase.status) && (rel.isRequester || rel.reviewer || rel.coordinator);
  const refs = await repo.decisionRefs(pool, caseId);
  const requesterFiles = files.filter((f) => f.kind === 'REQUESTER').length;
  const hasDecision = decisions.some((d) => d.valid);
  const submit = SUBMIT.some((p) => user.permissions.includes(p));
  // Bước duyệt trên hệ thống chỉ hiện khi luồng còn hiệu lực cho vòng này.
  const flowStatus = { CHO_DUYET: 'PENDING', DA_KY_DUYET: 'APPROVED', HOAN_TAT: 'APPROVED', KHONG_DUYET: 'REJECTED', CHO_BO_SUNG: 'RETURNED' }[kase.status];
  const stopped = ['CHO_BO_SUNG', 'KHONG_DUYET'].includes(kase.status);
  const showFlow = Boolean(kase.flow && flowStatus && (!kase.confirmedAt || kase.status === 'HOAN_TAT') && (!stopped || kase.flow[kase.stepIndex]?.actorId));
  const approvalSteps = showFlow
    ? await describeFlow(pool, kase.flow, { status: flowStatus, stepIndex: kase.stepIndex, division: kase.division, creatorIds: [kase.requesterId], user, type: 'review_case' })
    : [];
  return {
    ...summary(user, kase, parts, rel, now),
    revision: versionOf(kase, files),
    // Thiếu giá trị hoặc mã ngân sách: hiện cảnh báo, người đề xuất hoặc điều phối bổ sung được.
    valueGap: ['MOI_NHAN', 'DANG_REVIEW', 'CHO_BO_SUNG', 'CHO_CHOT', 'CHO_VENDOR', 'CHO_DUYET', 'DAT_YEU_CAU'].includes(kase.status) && !awaitsFinalCopy(kase)
      ? await valueGap(pool, kase).then(async (gap) => gap && { ...gap, codes: gap.budgetCode ? await costCodesFor(pool, kase.division) : [] }) : null,
    canFillValue: rel.isRequester || user.permissions.includes('review.coordinate'),
    slaHours: repo.slaHours(kase.docType) || null, urgentReason: kase.urgentReason, neededBy: kase.neededBy, prCode: kase.prCode, budgetCode: kase.budgetCode,
    amount: kase.amount, currency: kase.currency, supplierName: kase.supplierName, mergedInto: kase.mergedInto,
    // canOpen: tờ trình của người khác cùng Phòng ban gắn được nhưng không hẳn xem được.
    source: source && { id: source.id, code: source.code, title: source.title, status: source.status,
      canOpen: relate(user, source, await repo.partsOf(pool, [source.id])).canView },
    sourceBlocksSigning: kase.docType !== 'TO_TRINH' && blocksSigning(source),
    approvalSteps,
    external: kase.status === 'CHO_DUYET' && !rel.isRequester
      ? await externalInfo(pool, kase.flow, kase.stepIndex, user, { creatorIds: [kase.requesterId], division: kase.division })
      : null,
    // Hồ sơ đã vào vòng ký giữ cách bản ký, dù cấu hình đã đổi.
    approvalMode: kase.status === 'DAT_YEU_CAU' || (kase.confirmedAt && !kase.flow) ? 'SIGNED'
      : kase.confirmedAt ? 'SYSTEM'
      : open && kase.docType ? await approval.mode(pool, kase.docType, kase.division, kase) : null,
    approvalHistory: await history(pool, 'review_case', caseId),
    approvalActions: kase.status === 'CHO_DUYET'
      ? ['APPROVE', 'RETURN', 'REJECT'].filter((d) => d === 'APPROVE' || failAllowed(kase.flow[kase.stepIndex], d)) : [],
    lastApprovalStep: kase.status === 'CHO_DUYET' && kase.stepIndex === kase.flow.length - 1,
    signing: kase.confirmedAt && {
      signer: kase.signedBy, signedDate: kase.signedDate, documentNo: kase.documentNo, amount: kase.signedAmount,
      confirmedByName: kase.confirmedByName, confirmedAt: kase.confirmedAt,
    },
    can: {
      supplement: rel.isRequester && submit && open,
      withdraw: rel.isRequester && submit && open,
      reopen: rel.coordinator && ['CHO_CHOT', 'CHO_VENDOR', 'DAT_YEU_CAU', 'CHO_DUYET', 'TU_CHOI'].includes(kase.status),
      approve: rel.canApprove,
      comment: talking,
      addPart: rel.coordinator && open && Boolean(kase.docType) && parts.length < PART_COUNT,
      merge: rel.coordinator && activeCase(kase) && !hasDecision,
      uploadReview: rel.reviewer && open,
      uploadSigned: rel.isRequester && submit && signingOpen(kase),
      confirmSigning: rel.confirmer && (kase.status === 'DAT_YEU_CAU' || (awaitsFinalCopy(kase) && kase.requesterSigned > 0)),
    },
    parts: parts.map((p) => ({
      id: p.id, part: p.part, status: shownStatus(kase, p, rel), assigneeId: p.assigneeId, assigneeName: p.assigneeName,
      dueAt: p.dueAt, overdue: overdue(kase, p, now), ...partFlags(user, kase, p, rel),
    })),
    files: files.filter((f) => canSee(rel, f)).map((f) => ({
      id: f.id, name: f.name, kind: f.kind, versionLabel: versionLabel(f), round: f.round, seq: f.seq, sha256: f.sha256, size: f.size,
      uploadedByName: f.uploadedByName, channel: f.channel, createdAt: f.createdAt, visibility: f.visibility,
      stale: f.stale, scanStatus: f.scanStatus, related: f.related,
      canRemove: canRemoveFile(user.id, kase, f, refs, requesterFiles),
      canEditWord: canEditInWord(rel, kase, f),
      canMove: canMoveFile(rel, kase, f),
    })),
    decisions: decisions.filter((d) => !rel.isRequester || d.published).map(({ published, ...d }) => d),
    messages: messages.filter((m) => !rel.isRequester || m.visibility === 'SHARED')
      .map((m) => ({ ...m, canResolve: talking && discussion.canResolve(user.id, rel, m) })),
    mentionable: talking ? await discussion.mentionable(pool, kase, parts) : [],
    finalCopy: awaitsFinalCopy(kase),
    closing: await closingView(pool, user, kase, parts, files.filter((f) => canSee(rel, f)), messages.filter((m) => !m.parentId && m.status === 'OPEN').length),
    needsSummary: rel.reviewer && open && await needsSummary(pool, kase, user.id),
  };
}

// Tệp người này được xem trong hồ sơ, bỏ tệp có mã độc.
async function visibleFiles(user, caseId) {
  const { rel } = await access(user, caseId);
  return (await repo.filesOf(pool, caseId)).filter((f) => canSee(rel, f) && f.scanStatus !== 'INFECTED');
}

async function fileForDownload(user, fileId) {
  const found = (await pool.query('SELECT case_id FROM review_files WHERE id = $1', [fileId])).rows[0];
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  const { rel } = await access(user, found.case_id);
  const file = (await repo.filesOf(pool, found.case_id)).find((f) => f.id === fileId);
  if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  if (!canSee(rel, file)) throw repo.forbidden('Tệp này là nội bộ.');
  return file;
}

async function report() {
  const byStatus = (await pool.query('SELECT status, count(*)::int AS n FROM review_cases GROUP BY status')).rows;
  const rounds = (await pool.query(`SELECT COALESCE(avg(round), 0)::float8 AS n FROM review_cases WHERE status <> 'DA_GOP'`)).rows[0].n;
  const late = (await pool.query(
    `SELECT count(*)::int AS n FROM review_parts p JOIN review_cases k ON k.id = p.case_id
     WHERE k.status IN ('MOI_NHAN','DANG_REVIEW') AND p.status IN ('CHO_NHAN','DANG_XEM') AND p.due_at < now()`,
  )).rows[0].n;
  const decisions = (await pool.query('SELECT part, started_at, decided_at FROM review_decisions')).rows;
  const holidays = repo.holidays();
  const byPart = ['FINANCE', 'LEGAL'].map((part) => {
    const own = decisions.filter((d) => d.part === part);
    const hours = own.reduce((n, d) => n + businessHoursBetween(d.started_at, d.decided_at, holidays), 0);
    return { part, decided: own.length, avgHours: own.length ? Math.round((hours / own.length) * 10) / 10 : 0 };
  });
  const map = Object.fromEntries(byStatus.map((r) => [r.status, r.n]));
  return {
    total: byStatus.reduce((n, r) => n + r.n, 0),
    byStatus: map,
    overdueParts: late,
    avgRounds: Math.round(rounds * 10) / 10,
    merged: map.DA_GOP || 0,
    byPart,
  };
}

module.exports = { caseDetail, fileForDownload, listCases, report, visibleFiles };
