// Quy tắc thuần của QT-03: không DB, không thư viện ngoài.
const DOC_TYPES = [
  { code: 'TO_TRINH', label: 'Tờ trình' },
  { code: 'HOP_DONG', label: 'Hợp đồng' },
  { code: 'PHU_LUC', label: 'Phụ lục hợp đồng' },
];
const DOC_CODES = DOC_TYPES.map((d) => d.code);
const REQUIRED_PARTS = { TO_TRINH: ['FINANCE'], HOP_DONG: ['FINANCE', 'LEGAL'], PHU_LUC: ['FINANCE', 'LEGAL'] };
const PART_LABELS = { FINANCE: 'Tài chính', LEGAL: 'Pháp chế' };
const STATUS_LABELS = {
  MOI_NHAN: 'Mới nhận', DANG_REVIEW: 'Đang rà soát', CHO_BO_SUNG: 'Chờ bổ sung', DAT_YEU_CAU: 'Đạt yêu cầu',
  TU_CHOI: 'Từ chối', DA_HUY: 'Đã hủy', DA_GOP: 'Đã gộp',
};
const OPEN_STATUSES = ['MOI_NHAN', 'DANG_REVIEW', 'CHO_BO_SUNG'];
const OPEN_PARTS = ['CHO_NHAN', 'DANG_XEM'];
const RESULT_STATUS = { DAT: 'DAT_YEU_CAU', BO_SUNG: 'CHO_BO_SUNG', TU_CHOI: 'TU_CHOI' };
// Giả định, chờ FAD/Legal xác nhận (QT03-Q-01). Đơn vị: giờ làm việc.
const SLA_HOURS = { TO_TRINH: 16, HOP_DONG: 40, PHU_LUC: 24 };

// Mục 4.1. Nhận trạng thái các phiếu, trả trạng thái hồ sơ.
function aggregate(statuses) {
  if (statuses.includes('TU_CHOI')) return 'TU_CHOI';
  if (!statuses.length || statuses.some((s) => OPEN_PARTS.includes(s))) return 'DANG_REVIEW';
  if (statuses.includes('BO_SUNG')) return 'CHO_BO_SUNG';
  return statuses.every((s) => s === 'DAT') ? 'DAT_YEU_CAU' : 'DANG_REVIEW';
}

// Hợp đồng, phụ lục soát song song được, nhưng chưa được Đạt khi tờ trình liên quan chưa đạt.
const blocksPass = (result, source) => result === 'DAT' && Boolean(source) && source.status !== 'DAT_YEU_CAU';

const financeRole = (docType) => (docType === 'TO_TRINH' ? 'FAD_CHECKER_1' : 'FAD_ACCOUNTANT');

// Người dùng có được nhận và kết luận loại phiếu này không (chưa xét người đề xuất).
function eligible(user, part, docType) {
  if (user.isSystem) return false;
  if (part === 'LEGAL') return user.permissions.includes('review.legal');
  return user.permissions.includes('review.finance') && user.roles.includes(financeRole(docType));
}

// Quan hệ của người xem với một hồ sơ. Người đề xuất luôn chỉ là người đề xuất (QT03-BR-08).
function relation(user, requesterId, docType, parts) {
  const isRequester = user.id === requesterId;
  const has = (p) => !isRequester && user.permissions.includes(p);
  const coordinator = has('review.coordinate');
  const auditor = has('review.audit');
  const reviewer = !isRequester && parts.some((p) => eligible(user, p.part, docType));
  return { isRequester, coordinator, auditor, reviewer, canView: isRequester || coordinator || auditor || reviewer };
}

// Bộ tệp của một vòng: bản mới nhất của người đề xuất theo từng tên tệp, mang sang vòng sau.
function fileSet(files, round) {
  const latest = new Map();
  const own = files.filter((f) => f.kind === 'REQUESTER' && f.round <= round).sort((a, b) => a.round - b.round || a.id - b.id);
  for (const f of own) latest.set(f.name.toLowerCase(), f);
  return [...latest.values()];
}

const versionLabel = (f) => `v${f.round}.${f.seq}`;

module.exports = {
  DOC_CODES, DOC_TYPES, OPEN_PARTS, OPEN_STATUSES, PART_LABELS, REQUIRED_PARTS, RESULT_STATUS, SLA_HOURS,
  STATUS_LABELS, aggregate, blocksPass, eligible, fileSet, financeRole, relation, versionLabel,
};
