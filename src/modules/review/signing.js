// Vòng ký: người đề xuất đính bản đã ký, FAD kiểm tra và xác nhận. Không duyệt từng cấp trên hệ thống.
const { reserve } = require('../budget/index');
const { userProfile, usersWithPermission } = require('../identity/index');
const { HttpError } = require('../../shared/http');
const notify = require('./notify');
const repo = require('./repo');
const { blocksSigning, confirmPermission } = require('./rules');
const uploads = require('./uploads');

const { badState, forbidden, log } = repo;
const WAITING = 'DAT_YEU_CAU';

async function addSignedFiles(c, actor, caseId, files) {
  const kase = await repo.lockCase(c, caseId);
  if (kase.requesterId !== actor.id) throw forbidden('Chỉ người đề xuất đính được bản đã ký.');
  if (kase.status !== WAITING) throw badState('Chỉ đính bản ký khi hồ sơ đã đạt rà soát và đang chờ ký.');
  await uploads.saveSignedFiles(c, kase, files, actor.id);
  await log(c, actor.id, 'SIGNED_UPLOAD', caseId, { files: files.map((f) => ({ name: f.name, sha256: f.sha256 })) });
  for (const u of await usersWithPermission(c, confirmPermission(kase.docType))) {
    if (u.id === kase.requesterId) continue;
    await notify.enqueue(c, { to: u, kase, subject: 'Bản ký chờ xác nhận', body: `Hồ sơ ${kase.code} đã đính bản ký, chờ xác nhận.` });
  }
}

const reasonOf = (text, message) => {
  const reason = (text || '').trim();
  if (reason.length < 10) throw new HttpError(400, 'REASON_REQUIRED', message);
  return reason;
};

// Tờ trình được duyệt thì giữ chỗ ngân sách; không giữ thì phải ghi lý do.
async function holdBudget(c, actor, kase, b) {
  if (kase.docType !== 'TO_TRINH') return null;
  if (!b.lineId) {
    return `Không giữ chỗ ngân sách: ${reasonOf(b.noReserveReason, 'Chọn dòng ngân sách để giữ chỗ, hoặc ghi lý do không giữ (tối thiểu 10 ký tự).')}`;
  }
  if (!b.reserveAmount) throw new HttpError(400, 'AMOUNT_REQUIRED', 'Cần nhập số tiền giữ chỗ (VND).');
  await reserve(c, actor.id, {
    lineId: b.lineId, amount: b.reserveAmount, refType: 'review_case', refId: kase.code, note: `Giữ chỗ theo tờ trình ${kase.code}`,
  });
  return `Đã giữ chỗ ngân sách ${b.reserveAmount.toLocaleString('vi-VN')} VND.`;
}

// Hợp đồng, phụ lục: tờ trình liên quan phải được duyệt trước; không gắn tờ trình thì ghi lý do.
async function sourceException(c, kase, b) {
  if (kase.docType === 'TO_TRINH') return null;
  const source = await repo.sourceOf(c, kase);
  if (blocksSigning(source)) {
    throw new HttpError(409, 'SOURCE_NOT_APPROVED', `Tờ trình ${source.code} chưa được duyệt nên chưa duyệt hợp đồng được.`);
  }
  if (source) return null;
  return `Không gắn tờ trình: ${reasonOf(b.noSourceReason, 'Hồ sơ không gắn tờ trình đã duyệt. Ghi lý do tối thiểu 10 ký tự.')}`;
}

async function approve(c, actor, kase, b) {
  if (!b.signer?.trim() || !b.signedDate || !b.documentNo?.trim()) {
    throw new HttpError(400, 'VALIDATION', 'Cần nhập người ký, ngày ký và số văn bản.');
  }
  if (new Date(`${b.signedDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày ký không được ở tương lai.');
  if (!kase.signedFiles) throw new HttpError(409, 'NO_SIGNED_FILE', 'Chưa có bản đã ký của vòng này.');
  const exception = await sourceException(c, kase, b);
  const hold = await holdBudget(c, actor, kase, b);
  await c.query(
    `UPDATE review_cases SET signed_by = $2, signed_date = $3, document_no = $4, signed_amount = $5,
       confirmed_by = $6, confirmed_at = now() WHERE id = $1`,
    [kase.id, b.signer.trim(), b.signedDate, b.documentNo.trim(), b.amount ?? null, actor.id],
  );
  return [`Người ký: ${b.signer.trim()}. Số văn bản: ${b.documentNo.trim()}.`, hold, exception, b.reason?.trim()].filter(Boolean).join('\n');
}

const OUTCOMES = {
  APPROVE: { status: 'DA_KY_DUYET', title: 'Hồ sơ đã ký duyệt' },
  RETURN: { status: 'CHO_BO_SUNG', title: 'Hồ sơ quay lại vòng rà soát' },
  REJECT: { status: 'KHONG_DUYET', title: 'Hồ sơ không được duyệt' },
};

async function confirmSigning(c, actor, caseId, b) {
  const kase = await repo.lockCase(c, caseId);
  if (!actor.permissions.includes(confirmPermission(kase.docType)) || kase.requesterId === actor.id) {
    throw forbidden('Không xác nhận bản ký của hồ sơ do chính mình đề xuất.');
  }
  if (kase.status !== WAITING) throw badState('Hồ sơ không ở trạng thái chờ ký.');
  const { status, title } = OUTCOMES[b.decision];
  const note = b.decision === 'APPROVE'
    ? await approve(c, actor, kase, b)
    : reasonOf(b.reason, 'Cần ghi lý do tối thiểu 10 ký tự.');
  if (b.decision === 'RETURN') await repo.resetParts(c, kase, new Date());
  await repo.setStatus(c, caseId, status);
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `${title}.\n${note}`, visibility: 'SHARED' });
  await log(c, actor.id, `SIGNING_${b.decision}`, caseId, { round: kase.round });
  await notify.enqueue(c, { to: await userProfile(c, kase.requesterId), kase, subject: title, body: `${title}: ${kase.code}.\n${note}` });
  return status;
}

module.exports = { addSignedFiles, confirmSigning, holdBudget, reasonOf, sourceException };
