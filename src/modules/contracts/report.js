// Ghép hợp đồng đã khai, hợp đồng đã ký trên cổng và hồ sơ đang xử lý thành một báo cáo.
const { daysBetween, evaluate } = require('./metrics');

const SIGNED = ['DA_KY_DUYET', 'HOAN_TAT'];
const ENDED = ['TU_CHOI', 'KHONG_DUYET'];

function buildReport({ records, milestones, cases, today }) {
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
    return {
      ...r,
      caseCode: source?.code || null,
      kind: r.parentId || source?.docType === 'PHU_LUC' ? 'PHU_LUC' : 'HOP_DONG',
      cycleDays: source?.confirmedDate ? daysBetween(source.createdDate, source.confirmedDate) : null,
      rounds: source?.round ?? null,
      ...evaluate(r, { today, appendixTotal, source }),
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
