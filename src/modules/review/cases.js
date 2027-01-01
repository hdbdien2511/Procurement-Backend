// Vòng đời hồ sơ. Mọi hàm chạy trong giao dịch của nơi gọi.
const { HttpError } = require('../../shared/http');
const { userProfile, usersWithPermission, userAccess } = require('../identity/index');
const { costCodesFor, findCostCode } = require('../catalog/index');
const approval = require('./approval');
const { gapOf, gapText, valueGap } = require('./case-value');
const notify = require('./notify');
const repo = require('./repo');
const { CONTRACT_DOCS, canMoveFile, canRemoveFile, DEAD_SOURCE, OPEN_STATUSES, PART_LABELS, REQUIRED_PARTS, confirmPermission, eligible, fileSet, relation } = require('./rules');
const { localYear } = require('./sla');
const uploads = require('./uploads');

const { badState, forbidden, log } = repo;

const formatTime = (date) => new Date(date).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false });
const fileMeta = (files) => files.map((f) => ({ name: f.name, sha256: f.sha256 }));

async function nextCode(c, now) {
  const year = localYear(now);
  const r = await c.query(
    `INSERT INTO review_counters (year, last_no) VALUES ($1, 1)
     ON CONFLICT (year) DO UPDATE SET last_no = review_counters.last_no + 1 RETURNING last_no`,
    [year],
  );
  return `REV-${year}-${String(r.rows[0].last_no).padStart(4, '0')}`;
}

// Tờ trình của chính mình (chưa bị từ chối, hủy, gộp), hoặc tờ trình đã duyệt của cùng Phòng ban.
const APPROVED_SOURCE = ['DA_KY_DUYET', 'HOAN_TAT'];
const linkable = (userId, division, source) => source.docType === 'TO_TRINH' && !DEAD_SOURCE.includes(source.status)
  && (source.requesterId === userId || (Boolean(division) && source.division === division && APPROVED_SOURCE.includes(source.status)));

const divisionOf = async (c, actor) => (await userProfile(c, actor.id)).department || actor.divisions?.[0] || null;

// Danh sách tờ trình chọn được, kèm số đã khai để điền sẵn hợp đồng.
async function sourceOptions(c, actor) {
  const division = await divisionOf(c, actor);
  const rows = (await c.query(
    `SELECT id FROM review_cases WHERE doc_type = 'TO_TRINH' AND (requester_id = $1 OR division = $2) ORDER BY id DESC LIMIT 500`,
    [actor.id, division],
  )).rows;
  const out = [];
  for (const { id } of rows) {
    const s = await repo.getCase(c, id);
    if (linkable(actor.id, division, s)) {
      out.push({ id: s.id, code: s.code, title: s.title, status: s.status, docType: s.docType, amount: s.amount, currency: s.currency,
        supplierName: s.supplierName, prCode: s.prCode, budgetCode: s.budgetCode });
    }
  }
  return out;
}

async function assertSource(c, actor, b, division) {
  const source = await repo.getCase(c, b.sourceCaseId);
  if (b.docType === 'TO_TRINH' || !linkable(actor.id, division, source)) {
    throw new HttpError(400, 'BAD_SOURCE', 'Tờ trình liên quan không hợp lệ.');
  }
}

// Người được chỉ định trong luồng, nếu còn đủ điều kiện; không thì để cả nhóm nhận.
async function namedReviewer(c, kase, step) {
  if (!step.userId || step.userId === kase.requesterId) return null;
  const user = await userAccess(c, step.userId);
  return user?.active && eligible(user, step.part, kase.docType, step.role) ? step.userId : null;
}

async function fillValue(c, actor, caseId, b) {
  const kase = await repo.lockCase(c, caseId);
  if (kase.requesterId !== actor.id && !actor.permissions.includes('review.coordinate')) {
    throw forbidden('Chỉ người đề xuất hoặc điều phối bổ sung được.');
  }
  if (![...OPEN_STATUSES, 'CHO_DUYET', 'DAT_YEU_CAU'].includes(kase.status)) throw badState('Hồ sơ đã kết thúc hoặc đã duyệt, không bổ sung được.');
  const gap = await valueGap(c, kase);
  if (!gap) throw badState('Hồ sơ không thiếu giá trị hay mã ngân sách.');
  const done = [];
  if (gap.amount) {
    if (!b.amount) throw new HttpError(400, 'VALIDATION', 'Cần nhập giá trị hồ sơ.');
    const currency = b.currency || kase.currency || 'VND';
    await c.query('UPDATE review_cases SET amount = $2, currency = $3, updated_at = now() WHERE id = $1', [caseId, b.amount, currency]);
    done.push(`Giá trị ${b.amount.toLocaleString('vi-VN')} ${currency}`);
  }
  if (gap.budgetCode) {
    const code = b.budgetCode ? await findCostCode(c, b.budgetCode, kase.division) : null;
    if (!code) throw new HttpError(400, 'VALIDATION', 'Mã ngân sách không thuộc danh mục đang dùng của Phòng ban.');
    await c.query('UPDATE review_cases SET budget_code = $2, updated_at = now() WHERE id = $1', [caseId, code]);
    done.push(`Mã ngân sách ${code}`);
  }
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `Bổ sung: ${done.join(', ')}.`, visibility: 'SHARED' });
  await log(c, actor.id, 'FILL_VALUE', caseId, { amount: gap.amount ? b.amount : undefined, currency: b.currency, budgetCode: b.budgetCode, before: { amount: kase.amount, budgetCode: kase.budgetCode } });
}

// Tạo phiếu rà soát đúng theo các bước rà soát của luồng. Trả về số phiếu.
async function addParts(c, kase, now) {
  const steps = await approval.reviewPlan(c, kase.docType, kase.division);
  let assigned = false;
  for (const step of steps) {
    const userId = await namedReviewer(c, kase, step);
    assigned = assigned || Boolean(userId);
    await repo.insertPart(c, kase.id, step.part, kase.docType, now, { ...step, userId });
  }
  if (assigned) await repo.setStatus(c, kase.id, 'DANG_REVIEW');
  if (!steps.length) await approval.skipReview(c, kase);
  return steps.length;
}

async function createCase(c, actor, b, files, channel = 'PORTAL') {
  const now = new Date();
  const division = await divisionOf(c, actor);
  if (b.sourceCaseId) await assertSource(c, actor, b, division);
  // Thư không mang theo giá trị và mã ngân sách: nhận hồ sơ, chặn ở bước trình, duyệt, ký.
  if (channel !== 'EMAIL') {
    const found = b.budgetCode ? await findCostCode(c, b.budgetCode, division) : null;
    const gap = gapOf(b, Boolean(found));
    if (gap) {
      const wrong = gap.budgetCode && b.budgetCode ? { code: b.budgetCode, allowed: (await costCodesFor(c, division)).map((x) => x.code) } : null;
      throw new HttpError(400, 'VALUE_MISSING', gapText(gap, wrong));
    }
    if (found) b = { ...b, budgetCode: found };
  }
  const code = await nextCode(c, now);
  const contractKind = (CONTRACT_DOCS.includes(b.docType) && b.contractKind) || null;
  const r = await c.query(
    `INSERT INTO review_cases (code, doc_type, title, urgent, urgent_reason, needed_by, pr_code, budget_code, amount, currency,
       supplier_name, requester_id, division, channel, source_case_id, contract_kind, contract_kind_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
    [code, b.docType || null, b.title, Boolean(b.urgent), b.urgentReason || null, b.neededBy || null, b.prCode || null,
      b.budgetCode || null, b.amount ?? null, b.currency || null, b.supplierName || null, actor.id,
      division, channel, b.sourceCaseId || null,
      contractKind, contractKind && actor.id],
  );
  const id = r.rows[0].id;
  await uploads.saveRequesterFiles(c, id, files, { round: 1, uploadedBy: actor.id, channel });
  if (b.note) await repo.addMessage(c, id, { channel, authorId: actor.id, body: b.note, visibility: 'SHARED' });
  if (b.docType) await addParts(c, await repo.getCase(c, id), now);
  const kase = await repo.getCase(c, id);
  const parts = await repo.partsOf(c, [id]);
  await log(c, actor.id, 'CREATE', id, { code, channel, docType: kase.docType, files: fileMeta(files) });
  const latest = parts.reduce((d, p) => (p.dueAt > d ? p.dueAt : d), parts[0]?.dueAt);
  const due = parts.length ? `Hạn xử lý dự kiến: ${formatTime(latest)}.`
    : kase.docType ? 'Luồng không có bước rà soát, hồ sơ chuyển thẳng sang bước tiếp theo.' : 'Hồ sơ chờ điều phối phân loại.';
  await notify.toRequester(c, kase, 'Đã tiếp nhận hồ sơ',
    `Đã tiếp nhận hồ sơ ${code}: ${kase.title}.\n${due}\nĐể bổ sung, hãy trả lời đúng chuỗi thư này hoặc nộp bản mới trên cổng.`,
    { auto: channel === 'EMAIL' });
  if (parts.length) await notify.toReviewers(c, kase, parts, 'Phiếu rà soát mới', `Hồ sơ ${code} chờ rà soát.`);
  else if (!kase.docType) for (const u of await notify.coordinators(c, kase)) {
    await notify.enqueue(c, { to: u, kase, subject: 'Hồ sơ chờ phân loại', body: `Hồ sơ ${code} chưa có loại hồ sơ.` });
  }
  return kase;
}

// Xem trước luồng khi gửi: người đủ điều kiện ở từng bước, không gồm người đề xuất.
async function previewRoute(c, actor, docType) {
  const kase = { requesterId: actor.id, docType };
  const names = (users) => users.map((u) => u.fullName.replace(/\s*\(.*\)$/, ''));
  const parts = [];
  const confirmers = await usersWithPermission(c, confirmPermission(docType));
  const profile = await userProfile(c, actor.id);
  const division = profile.department || actor.divisions?.[0] || null;
  for (const step of await approval.reviewPlan(c, docType, division)) {
    const userId = await namedReviewer(c, kase, step);
    const users = await notify.eligibleUsers(c, kase, step.part, step.role);
    parts.push({
      part: step.part, role: step.role, slaHours: step.slaDays ? step.slaDays * 8 : repo.slaHours(docType),
      people: names(userId ? users.filter((u) => u.id === userId) : users),
    });
  }
  const slaHours = Math.max(0, ...parts.map((p) => p.slaHours));
  const flow = await approval.preview(c, docType, division, actor.id);
  return {
    approval: flow.approval, approvalSteps: flow.steps,
    docType, slaHours, dueAt: parts.length ? repo.dueFor(docType, new Date(), slaHours) : null, parts,
    confirmers: names(confirmers.filter((u) => u.id !== actor.id)),
    matrix: Object.entries(REQUIRED_PARTS).map(([code, list]) => ({ docType: code, parts: list, slaHours: repo.slaHours(code) })),
  };
}

// Mở vòng mới: kết luận vòng trước hết hiệu lực (QT03-BR-04).
async function openRound(c, kase) {
  const round = kase.round + 1;
  await c.query('UPDATE review_cases SET round = $2, updated_at = now() WHERE id = $1', [kase.id, round]);
  await repo.resetParts(c, kase, new Date());
  if (['CHO_BO_SUNG', 'CHO_CHOT', 'CHO_VENDOR'].includes(kase.status)) await repo.setStatus(c, kase.id, 'DANG_REVIEW');
  if (kase.docType && !(await repo.partsOf(c, [kase.id])).length) await approval.skipReview(c, kase);
  return round;
}

async function announceRound(c, kase, round) {
  await notify.toRequester(c, kase, 'Đã nhận bản mới', `Hồ sơ ${kase.code} mở vòng ${round}.`, { auto: true });
  await notify.toReviewers(c, kase, await repo.partsOf(c, [kase.id]), 'Có bản mới cần xem lại',
    `Hồ sơ ${kase.code} có bản mới (vòng ${round}). Kết luận của vòng trước không còn hiệu lực.`);
}

async function addVersion(c, actor, caseId, files, note, channel = 'PORTAL') {
  const kase = await repo.lockCase(c, caseId);
  if (kase.requesterId !== actor.id) throw forbidden('Chỉ người đề xuất nộp được bản mới.');
  if (!OPEN_STATUSES.includes(kase.status)) throw badState();
  const round = await openRound(c, kase);
  await uploads.saveRequesterFiles(c, caseId, files, { round, uploadedBy: actor.id, channel });
  if (note) await repo.addMessage(c, caseId, { channel, authorId: actor.id, body: note, visibility: 'SHARED' });
  await log(c, actor.id, 'VERSION', caseId, { round, files: fileMeta(files) });
  await announceRound(c, kase, round);
  return round;
}

async function loadRelation(c, actor, caseId) {
  const kase = await repo.lockCase(c, caseId);
  const parts = await repo.partsOf(c, [caseId]);
  return { kase, parts, rel: relation(actor, kase.requesterId, kase.docType, parts) };
}

async function addReviewFiles(c, actor, caseId, files, basedOnRound) {
  const { kase, rel } = await loadRelation(c, actor, caseId);
  if (!rel.reviewer) throw forbidden();
  if (!OPEN_STATUSES.includes(kase.status)) throw badState();
  if (basedOnRound > kase.round) throw new HttpError(400, 'BAD_ROUND', 'Vòng không tồn tại.');
  await uploads.saveReviewerFiles(c, kase, files, { basedOnRound, uploadedBy: actor.id, channel: 'PORTAL' });
  await log(c, actor.id, 'FILE_UPLOAD', caseId, { basedOnRound, files: fileMeta(files) });
}

async function setRelated(c, actor, caseId, fileId, related) {
  const { kase, rel } = await loadRelation(c, actor, caseId);
  const file = (await repo.filesOf(c, caseId)).find((f) => f.id === fileId);
  if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  if (!canMoveFile(rel, kase, file)) throw forbidden('Chỉ chuyển được tệp đề xuất của hồ sơ đang rà soát.');
  await c.query('UPDATE review_files SET related = $2 WHERE id = $1', [fileId, related]);
  await log(c, actor.id, 'FILE_MOVE', caseId, { fileId, name: file.name, related });
}

// Xóa mềm: tệp ẩn khỏi hồ sơ, dòng dữ liệu và đối tượng lưu trữ vẫn còn.
async function removeFile(c, actor, caseId, fileId) {
  const kase = await repo.lockCase(c, caseId);
  const files = await repo.filesOf(c, caseId);
  const file = files.find((f) => f.id === fileId);
  if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  if (file.id === kase.baselineFileId) throw badState('Tệp đang là bản chốt, không xóa được.');
  const requesterFiles = files.filter((f) => f.kind === 'REQUESTER').length;
  if (!canRemoveFile(actor.id, kase, file, await repo.decisionRefs(c, caseId), requesterFiles)) {
    throw forbidden('Chỉ người tải lên xóa được, khi tệp chưa dùng để kết luận và hồ sơ còn ít nhất một tệp đề xuất.');
  }
  await c.query('UPDATE review_files SET deleted_at = now(), deleted_by = $2 WHERE id = $1', [fileId, actor.id]);
  await log(c, actor.id, 'FILE_REMOVE', caseId, { fileId, name: file.name, sha256: file.sha256 });
}

// actorId null: hệ thống tự hủy.
async function cancel(c, kase, actorId, reason) {
  const parts = await repo.partsOf(c, [kase.id]);
  await repo.closeParts(c, kase.id);
  await repo.setStatus(c, kase.id, 'DA_HUY');
  await repo.addMessage(c, kase.id, { authorId: actorId, body: `Hủy hồ sơ: ${reason}`, visibility: 'SHARED' });
  await log(c, actorId, actorId ? 'WITHDRAW' : 'AUTO_CANCEL', kase.id);
  await notify.toRequester(c, kase, 'Hồ sơ đã hủy', `Hồ sơ ${kase.code} đã hủy. Lý do: ${reason}`);
  await notify.toReviewers(c, kase, parts.filter((p) => p.assigneeId), 'Hồ sơ đã hủy', `Hồ sơ ${kase.code} đã hủy.`);
}

async function withdraw(c, actor, caseId, reason) {
  const kase = await repo.lockCase(c, caseId);
  if (kase.requesterId !== actor.id) throw forbidden('Chỉ người đề xuất rút được hồ sơ.');
  if (!OPEN_STATUSES.includes(kase.status)) throw badState();
  await cancel(c, kase, actor.id, reason);
}

// Điều phối, không bao giờ trên hồ sơ của chính mình.
async function lockForCoordinator(c, actor, caseId) {
  const kase = await repo.lockCase(c, caseId);
  if (!actor.permissions.includes('review.coordinate') || kase.requesterId === actor.id) {
    throw forbidden('Không điều phối hồ sơ của chính mình.');
  }
  return kase;
}

async function reopen(c, actor, caseId, reason) {
  const kase = await lockForCoordinator(c, actor, caseId);
  if (!['CHO_CHOT', 'CHO_VENDOR', 'DAT_YEU_CAU', 'CHO_DUYET', 'TU_CHOI'].includes(kase.status)) throw badState('Chỉ mở lại hồ sơ đã đạt hoặc bị từ chối.');
  await repo.resetParts(c, kase, new Date());
  await repo.setStatus(c, caseId, 'DANG_REVIEW');
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `Mở lại hồ sơ: ${reason}`, visibility: 'SHARED' });
  if (!(await repo.partsOf(c, [caseId])).length) await approval.skipReview(c, kase);
  await log(c, actor.id, 'REOPEN', caseId, { from: kase.status });
  await notify.toRequester(c, kase, 'Hồ sơ được mở lại', `Hồ sơ ${kase.code} được mở lại, kết quả trước không còn hiệu lực. Lý do: ${reason}`);
  await notify.toReviewers(c, kase, await repo.partsOf(c, [caseId]), 'Hồ sơ được mở lại', `Hồ sơ ${kase.code} cần kết luận lại.`);
}

async function addPart(c, actor, caseId, part, reason) {
  const kase = await lockForCoordinator(c, actor, caseId);
  if (!OPEN_STATUSES.includes(kase.status) || !kase.docType) throw badState();
  if ((await repo.partsOf(c, [caseId])).some((p) => p.part === part)) throw new HttpError(409, 'DUPLICATE', 'Hồ sơ đã có phiếu này.');
  const step = (await approval.reviewPlan(c, kase.docType, kase.division)).find((s) => s.part === part);
  await repo.insertPart(c, caseId, part, kase.docType, new Date(), step && { ...step, userId: null });
  if (['CHO_CHOT', 'CHO_VENDOR'].includes(kase.status)) await repo.setStatus(c, caseId, 'DANG_REVIEW');
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `Thêm phiếu ${PART_LABELS[part]}: ${reason}`, visibility: 'INTERNAL' });
  await log(c, actor.id, 'ADD_PART', caseId, { part });
  await notify.toReviewers(c, kase, [{ part, assigneeId: null, roleCode: step?.role }], 'Phiếu rà soát mới', `Hồ sơ ${kase.code} chờ rà soát.`);
}

async function classify(c, actor, caseId, docType) {
  const kase = await lockForCoordinator(c, actor, caseId);
  if (kase.docType || kase.status !== 'MOI_NHAN') throw badState('Chỉ phân loại hồ sơ mới chưa có loại.');
  await c.query('UPDATE review_cases SET doc_type = $2, updated_at = now() WHERE id = $1', [caseId, docType]);
  const now = new Date();
  await addParts(c, await repo.getCase(c, caseId), now);
  await log(c, actor.id, 'CLASSIFY', caseId, { docType });
  const fresh = await repo.getCase(c, caseId);
  await notify.toReviewers(c, fresh, await repo.partsOf(c, [caseId]), 'Phiếu rà soát mới', `Hồ sơ ${kase.code} chờ rà soát.`);
}

// QT03-E5. Cùng người đề xuất: tệp thành phiên bản mới. Khác người: chỉ là tài liệu tham khảo nội bộ.
async function merge(c, actor, sourceId, targetId) {
  if (sourceId === targetId) throw new HttpError(400, 'BAD_MERGE', 'Không gộp hồ sơ vào chính nó.');
  // Khóa theo thứ tự id để tránh khóa chéo.
  for (const id of [sourceId, targetId].sort((a, b) => a - b)) await repo.lockCase(c, id);
  const source = await lockForCoordinator(c, actor, sourceId);
  const target = await lockForCoordinator(c, actor, targetId);
  if (!['MOI_NHAN', 'DANG_REVIEW'].includes(source.status)) throw badState();
  if ((await c.query('SELECT 1 FROM review_decisions WHERE case_id = $1 AND valid LIMIT 1', [sourceId])).rowCount) {
    throw badState('Hồ sơ đã có kết luận, không gộp được.');
  }
  if (!OPEN_STATUSES.includes(target.status)) throw badState('Hồ sơ gốc đã kết thúc.');
  const moved = fileSet(await repo.filesOf(c, sourceId), source.round);
  const same = source.requesterId === target.requesterId;
  const round = same && moved.length ? await openRound(c, target) : target.round;
  let seq = same ? 0 : await uploads.nextSeq(c, targetId, round);
  for (const f of moved) {
    await uploads.insertRow(c, targetId, f, {
      round, seq, kind: same ? 'REQUESTER' : 'REVIEWER', uploadedBy: f.uploadedBy, channel: f.channel,
      visibility: same ? 'SHARED' : 'INTERNAL',
    });
    if (!same) seq += 1;
  }
  const parts = await repo.partsOf(c, [sourceId]);
  await repo.closeParts(c, sourceId);
  await repo.setStatus(c, sourceId, 'DA_GOP');
  await c.query('UPDATE review_cases SET merged_into = $2 WHERE id = $1', [sourceId, targetId]);
  await repo.addMessage(c, targetId, { authorId: actor.id, body: `Gộp hồ sơ ${source.code}.`, visibility: 'INTERNAL' });
  await log(c, actor.id, 'MERGE', sourceId, { into: targetId });
  await notify.toRequester(c, source, 'Hồ sơ đã được gộp', `Hồ sơ ${source.code} đã gộp vào ${target.code}.`);
  await notify.toReviewers(c, source, parts.filter((p) => p.assigneeId), 'Hồ sơ đã được gộp', `Hồ sơ ${source.code} đã gộp vào ${target.code}.`);
  if (same && moved.length) await announceRound(c, target, round);
}

module.exports = { sourceOptions,
  addPart, addReviewFiles, addVersion, cancel, classify, createCase, fillValue, formatTime, merge, previewRoute, removeFile, setRelated, reopen, withdraw,
};
