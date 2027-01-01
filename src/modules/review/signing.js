// Vòng ký: người đề xuất đính bản đã ký, FAD kiểm tra và xác nhận. Không duyệt từng cấp trên hệ thống.
const { lineInfo, reserve } = require('../budget/index');
const { openProposalHolds } = require('../purchasing/index');
const { activeRates, priceLine } = require('../catalog/index');
const { userProfile, usersWithPermission } = require('../identity/index');
const { HttpError } = require('../../shared/http');
const notify = require('./notify');
const { assertValue } = require('./case-value');
const repo = require('./repo');
const { awaitsFinalCopy, blocksSigning, confirmPermission, CONTRACT_DOCS, signingOpen } = require('./rules');
const uploads = require('./uploads');

const { badState, forbidden, log } = repo;
const WAITING = 'DAT_YEU_CAU';

async function addSignedFiles(c, actor, caseId, files) {
  const kase = await repo.lockCase(c, caseId);
  if (kase.requesterId !== actor.id) throw forbidden('Chỉ người đề xuất đính được bản đã ký.');
  if (!signingOpen(kase)) throw badState('Chỉ đính bản ký khi hồ sơ đang chờ ký, hoặc hợp đồng đã duyệt chờ bản ký cuối.');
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
  const differences = await checkHoldLine(c, kase, b);
  const why = differences.length
    ? reasonOf(b.reserveDiffReason, `${differences.join(' ')} Ghi lý do tối thiểu 10 ký tự.`)
    : null;
  await reserve(c, actor.id, {
    lineId: b.lineId, amount: b.reserveAmount, refType: 'review_case', refId: kase.code, note: `Giữ chỗ theo tờ trình ${kase.code}`,
  });
  const held = `Đã giữ chỗ ngân sách ${b.reserveAmount.toLocaleString('vi-VN')} VND.`;
  return why ? `${held} ${differences.join(' ')} Lý do: ${why}` : held;
}

// Dòng giữ chỗ phải của đúng Phòng ban và không thuộc năm cũ. Lệch giá trị, mã chi phí thì trả về để bắt ghi lý do.
async function checkHoldLine(c, kase, b) {
  const line = await lineInfo(c, b.lineId);
  if (!line) throw new HttpError(404, 'LINE_NOT_FOUND', 'Không tìm thấy dòng ngân sách.');
  if (kase.division && line.division !== kase.division) {
    throw new HttpError(409, 'HOLD_WRONG_DIVISION', `Dòng ngân sách thuộc ${line.division}, tờ trình của ${kase.division}. Chọn dòng cùng Phòng ban.`);
  }
  const thisYear = new Date(Date.now() + 7 * 3600000).getUTCFullYear();
  if (line.year < thisYear) throw new HttpError(409, 'HOLD_OLD_YEAR', `Không giữ chỗ trên ngân sách năm ${line.year} đã qua.`);
  const differences = [];
  if (kase.amount !== null && kase.amount !== undefined) {
    const priced = priceLine(await activeRates(c), { amount: Number(kase.amount), currency: kase.currency || 'VND' });
    if (!priced) differences.push(`Không quy đổi được ${kase.currency} ra VND để đối chiếu.`);
    else if (priced.amount !== b.reserveAmount) {
      differences.push(`Số giữ chỗ khác giá trị tờ trình (${priced.amount.toLocaleString('vi-VN')} VND).`);
    }
  }
  if (kase.budgetCode && kase.budgetCode.trim().toUpperCase() !== line.costCode.toUpperCase()) {
    differences.push(`Mã chi phí của dòng (${line.costCode}) khác mã trên tờ trình (${kase.budgetCode}).`);
  }
  const holds = await openProposalHolds(c, b.lineId);
  if (holds.length) {
    const list = holds.map((x) => `${x.code} (${x.amount.toLocaleString('vi-VN')} VND)`).join(', ');
    differences.push(`Dòng này đang giữ chỗ cho yêu cầu mua ${list}. Nếu tờ trình này thuộc yêu cầu đó thì đừng chọn dòng, để không giữ hai lần.`);
  }
  return differences;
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

// Giá trị ký được thấp hơn giá trị trên hồ sơ (đàm phán giảm), không được cao hơn.
function checkSignedAmount(kase, amount) {
  if (kase.amount === null || kase.amount === undefined) return;
  if (amount === null || amount === undefined) throw new HttpError(400, 'VALIDATION', 'Cần nhập giá trị ký.');
  if (amount > Number(kase.amount)) {
    throw new HttpError(409, 'SIGNED_AMOUNT_EXCEEDS',
      `Giá trị ký ${amount.toLocaleString('vi-VN')} lớn hơn giá trị đã trình ${Number(kase.amount).toLocaleString('vi-VN')}. Đính lại bản ký đúng, hoặc lập hồ sơ mới cho phần chênh lệch.`);
  }
}

async function approve(c, actor, kase, b) {
  if (!b.signer?.trim() || !b.signedDate || !b.documentNo?.trim()) {
    throw new HttpError(400, 'VALIDATION', 'Cần nhập người ký, ngày ký và số văn bản.');
  }
  if (new Date(`${b.signedDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày ký không được ở tương lai.');
  // Bản ký cuối sau khi đã duyệt trên hệ thống: ngân sách và tờ trình nguồn đã xét ở bước duyệt.
  const final = awaitsFinalCopy(kase);
  if (!final) await assertValue(c, kase);
  checkSignedAmount(kase, b.amount);
  if (!(final ? kase.requesterSigned : kase.signedFiles)) throw new HttpError(409, 'NO_SIGNED_FILE', 'Chưa có bản đã ký của vòng này.');
  const exception = final ? null : await sourceException(c, kase, b);
  const hold = final ? null : await holdBudget(c, actor, kase, b);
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
  if (!signingOpen(kase)) throw badState('Hồ sơ không ở trạng thái chờ ký.');
  if (awaitsFinalCopy(kase) && b.decision !== 'APPROVE') throw badState('Hồ sơ đã được duyệt, chỉ xác nhận bản ký cuối.');
  // Hợp đồng, phụ lục có bản ký được xác nhận là hoàn tất.
  const contract = CONTRACT_DOCS.includes(kase.docType);
  const { status, title } = b.decision === 'APPROVE' && contract ? { status: 'HOAN_TAT', title: 'Hồ sơ hoàn tất, đã lưu bản ký' } : OUTCOMES[b.decision];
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
