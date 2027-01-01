// Ghép hợp đồng đã khai, hợp đồng đã ký trên cổng và hồ sơ đang xử lý thành một báo cáo.
const { daysBetween, evaluate } = require('./metrics');
const { annualReview, currentEnd } = require('./renewal');

const SIGNED = ['DA_KY_DUYET', 'HOAN_TAT'];
const ENDED = ['TU_CHOI', 'KHONG_DUYET'];

// Cảnh báo riêng của hợp đồng tự gia hạn; app không đọc được văn bản thì nhắc kiểm tay.
function renewalFlags(r, review, unreadable) {
  const flags = [];
  if (review?.status === 'LATE') flags.push({ code: 'REVIEW_LATE', group: 'TERM', level: 'bad', text: 'Quá hạn rà soát tự gia hạn hàng năm' });
  if (review?.status === 'DUE') flags.push({ code: 'REVIEW_DUE', group: 'TERM', level: 'warn', text: 'Đến kỳ rà soát tự gia hạn hàng năm' });
  if (unreadable && !r.autoRenew) flags.push({ code: 'CLAUSE_UNKNOWN', group: 'DATA', level: 'info', text: 'App không đọc được điều khoản gia hạn, cần kiểm tay' });
  return flags;
}

// Rà soát: qua cổng (đã đạt), đang rà soát trên cổng, khai tay là đã rà soát ngoài hệ thống, hoặc chưa.
const PASSED = [...SIGNED, 'DAT_YEU_CAU', 'CHO_DUYET'];
const reviewedOf = (r, source) => {
  if (source && PASSED.includes(source.status)) return 'PORTAL';
  if (r.reviewedOutside) return 'OUTSIDE';
  return source ? 'IN_PROGRESS' : 'NONE';
};

// Số hợp đồng gốc và số phụ lục; phụ lục chưa gắn hợp đồng gốc thì báo. Mã L8 lạ chỉ cảnh báo.
function catalogue(r, { source, parent, kind, costCodes }) {
  const appendix = kind === 'PHU_LUC';
  const l8Codes = r.l8Codes?.length ? r.l8Codes : [source?.budgetCode].filter(Boolean);
  const flags = [];
  if (appendix && !parent) flags.push({ code: 'APPENDIX_UNLINKED', group: 'DATA', level: 'warn', text: 'Phụ lục chưa gắn hợp đồng gốc' });
  const unknown = costCodes ? l8Codes.filter((code) => !costCodes.includes(code)) : [];
  if (unknown.length) flags.push({ code: 'L8_UNKNOWN', group: 'DATA', level: 'info', text: `Mã L8 không có trong danh mục: ${unknown.join(', ')}` });
  return {
    flags,
    fields: {
      contractNumber: appendix ? parent?.number || '' : r.number,
      appendixNumber: appendix ? r.number : '',
      signerHsc: r.signerHsc || source?.signer || null,
      l8Codes,
      l10Codes: r.l10Codes || [],
      reviewed: reviewedOf(r, source),
    },
  };
}

function buildReport({ records, milestones, cases, today, reviews = [], unreadable = [], costCodes = null, corrections = [] }) {
  const waiting = new Set(corrections.filter((x) => x.status === 'PENDING').map((x) => x.recordId));
  const corrected = new Set(corrections.filter((x) => x.status === 'APPROVED').map((x) => x.recordId));
  const caseById = new Map(cases.map((k) => [k.id, k]));
  const full = records.map((r) => ({ ...r, milestones: milestones.filter((m) => m.recordId === r.id) }));
  const declared = new Set(full.map((r) => r.caseId).filter(Boolean));
  // Hợp đồng đã ký trên cổng nhưng chưa ai khai thời hạn, thanh toán.
  const pending = cases.filter((k) => SIGNED.includes(k.status) && !declared.has(k.id)).map((k) => ({
    id: null, caseId: k.id, number: k.documentNo || k.code, title: k.title, parentId: null, supplierName: k.supplierName || '',
    division: k.division, ownerName: null, amount: k.signedAmount ?? k.amount ?? 0, currency: k.currency || 'VND',
    signedDate: k.signedDate, startDate: null, endDate: null, autoRenew: false, noticeDays: 0, guaranteeAmount: null,
    guaranteeExpiry: null, warrantyEnd: null, state: 'ACTIVE', note: null, milestones: [],
  }));

  const contracts = [...full, ...pending].map((r) => {
    const source = r.caseId ? caseById.get(r.caseId) : null;
    const appendixTotal = r.id === null ? 0 : full
      .filter((x) => x.parentId === r.id && x.currency === r.currency)
      .reduce((n, x) => n + x.amount, 0);
    const review = annualReview(r, reviews.filter((x) => x.recordId === r.id), today);
    // Hợp đồng tự gia hạn đã qua ngày hết hiệu lực thì tính theo kỳ đang chạy.
    const out = evaluate({ ...r, endDate: currentEnd(r, today) }, { today, appendixTotal, source });
    const kind = r.parentId || source?.docType === 'PHU_LUC' ? 'PHU_LUC' : 'HOP_DONG';
    const listed = catalogue(r, { source, parent: full.find((x) => x.id === r.parentId), kind, costCodes });
    return {
      ...r,
      ...listed.fields,
      corrected: corrected.has(r.id),
      review,
      caseCode: source?.code || null,
      kind,
      cycleDays: source?.confirmedDate ? daysBetween(source.createdDate, source.confirmedDate) : null,
      rounds: source?.round ?? null,
      ...out,
      flags: [...out.flags, ...renewalFlags(r, review, unreadable.includes(r.caseId)), ...listed.flags,
        ...(waiting.has(r.id) ? [{ code: 'CORRECTION_PENDING', group: 'DATA', level: 'warn', text: 'Có đính chính chờ duyệt' }] : [])],
    };
  });

  const pipeline = cases.filter((k) => !SIGNED.includes(k.status) && !ENDED.includes(k.status)).map((k) => ({
    id: k.id, code: k.code, title: k.title, docType: k.docType, status: k.status, division: k.division,
    supplierName: k.supplierName || '', amount: k.amount, currency: k.currency || 'VND', round: k.round, overdue: k.overdue,
    openDays: daysBetween(k.createdDate, today), idleDays: daysBetween(k.updatedDate, today),
  }));

  return { today, contracts, pipeline };
}

module.exports = { buildReport };
