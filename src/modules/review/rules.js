// Quy tắc thuần của QT-03: không DB, không thư viện ngoài.
const DOC_TYPES = [
  { code: 'TO_TRINH', label: 'Tờ trình' },
  { code: 'HOP_DONG', label: 'Hợp đồng' },
  { code: 'PHU_LUC', label: 'Phụ lục hợp đồng' },
];
const CONTRACT_DOCS = ['HOP_DONG', 'PHU_LUC'];
// Loại hợp đồng quyết định quy tắc rà soát nào được áp. KHAC áp mọi quy tắc.
const CONTRACT_KINDS = [
  { code: 'MUA_HANG', label: 'Mua hàng hóa, thiết bị' },
  { code: 'PHAN_MEM', label: 'Phần mềm, triển khai hệ thống' },
  { code: 'DICH_VU', label: 'Bảo trì, dịch vụ' },
  { code: 'THI_CONG', label: 'Sửa chữa, thi công' },
  { code: 'TU_VAN', label: 'Tư vấn' },
  { code: 'SAAS', label: 'Thuê bao SaaS, cloud' },
  { code: 'THUE_MAT_BANG', label: 'Thuê mặt bằng' },
  { code: 'SU_KIEN', label: 'Marketing, sự kiện' },
  { code: 'NHAN_SU', label: 'Thuê ngoài nhân sự' },
  { code: 'NDA', label: 'NDA, ghi nhớ' },
  { code: 'KHAC', label: 'Khác' },
];
const KIND_CODES = CONTRACT_KINDS.map((k) => k.code);
const DOC_CODES = DOC_TYPES.map((d) => d.code);
const REQUIRED_PARTS = { TO_TRINH: ['FINANCE'], HOP_DONG: ['FINANCE', 'LEGAL'], PHU_LUC: ['FINANCE', 'LEGAL'] };
const PART_LABELS = { FINANCE: 'Tài chính', LEGAL: 'Pháp chế' };
const STATUS_LABELS = {
  MOI_NHAN: 'Mới nhận', DANG_REVIEW: 'Đang rà soát', CHO_BO_SUNG: 'Chờ bổ sung', CHO_CHOT: 'Đạt, chờ trình duyệt', CHO_VENDOR: 'Chờ nhà cung cấp', DAT_YEU_CAU: 'Đạt, chờ ký', CHO_DUYET: 'Chờ phê duyệt',
  TU_CHOI: 'Từ chối', DA_HUY: 'Đã hủy', DA_GOP: 'Đã gộp', DA_KY_DUYET: 'Đã duyệt', KHONG_DUYET: 'Không được duyệt',
  HOAN_TAT: 'Hoàn tất',
};
const OPEN_STATUSES = ['MOI_NHAN', 'DANG_REVIEW', 'CHO_BO_SUNG', 'CHO_CHOT', 'CHO_VENDOR'];
const OPEN_PARTS = ['CHO_NHAN', 'DANG_XEM'];
const RESULT_STATUS = { DAT: 'DAT_YEU_CAU', BO_SUNG: 'CHO_BO_SUNG', TU_CHOI: 'TU_CHOI' };
// L-04: hạn 3-5 ngày làm việc. Đơn vị: giờ làm việc (8 giờ một ngày).
const SLA_HOURS = { TO_TRINH: 24, HOP_DONG: 40, PHU_LUC: 24 };
// Còn trao đổi được: hồ sơ chưa kết thúc.
const TALK_STATUSES = [...OPEN_STATUSES, 'DAT_YEU_CAU', 'CHO_DUYET'];

// Hợp đồng, phụ lục đã duyệt còn chờ bản ký cuối.
const awaitsFinalCopy = (kase) => CONTRACT_DOCS.includes(kase.docType) && kase.status === 'DA_KY_DUYET';
// Đang ở bước đính bản ký và chờ FAD xác nhận.
const signingOpen = (kase) => kase.status === 'DAT_YEU_CAU' || awaitsFinalCopy(kase);

// Mục 4.1. Nhận trạng thái các phiếu, trả trạng thái hồ sơ.
function aggregate(statuses) {
  if (statuses.includes('TU_CHOI')) return 'TU_CHOI';
  if (!statuses.length || statuses.some((s) => OPEN_PARTS.includes(s))) return 'DANG_REVIEW';
  if (statuses.includes('BO_SUNG')) return 'CHO_BO_SUNG';
  return statuses.every((s) => s === 'DAT') ? 'DAT_YEU_CAU' : 'DANG_REVIEW';
}

// Tờ trình nguồn đã hỏng thì hợp đồng không được lấy nó làm căn cứ.
const DEAD_SOURCE = ['TU_CHOI', 'DA_HUY', 'DA_GOP', 'KHONG_DUYET'];
// Hợp đồng, phụ lục rà soát song song được, nhưng chưa xác nhận đã ký khi tờ trình liên quan chưa ký duyệt.
const blocksSigning = (source) => Boolean(source) && source.status !== 'DA_KY_DUYET';

// Quyền gửi và xác nhận tách giữa tờ trình và hợp đồng, phụ lục.
const SUBMIT = ['review.submit', 'review.submit_contract'];
const CONFIRM = ['review.confirm', 'review.confirm_contract'];
const submitPermission = (docType) => SUBMIT[docType === 'TO_TRINH' ? 0 : 1];
const confirmPermission = (docType) => CONFIRM[docType === 'TO_TRINH' ? 0 : 1];

const financeRole = (docType) => (docType === 'TO_TRINH' ? 'FAD_CHECKER_1' : 'FAD_ACCOUNTANT');

// Người dùng có được nhận và kết luận loại phiếu này không (chưa xét người đề xuất).
// role: vai trò của bước rà soát trong luồng; phiếu cũ không có thì Tài chính theo loại hồ sơ.
function eligible(user, part, docType, role = null) {
  if (user.isSystem) return false;
  const need = role || (part === 'FINANCE' ? financeRole(docType) : null);
  return user.permissions.includes(part === 'LEGAL' ? 'review.legal' : 'review.finance') && (!need || user.roles.includes(need));
}

// Quan hệ của người xem với một hồ sơ. Người đề xuất luôn chỉ là người đề xuất (QT03-BR-08).
function relation(user, requesterId, docType, parts, status) {
  const isRequester = user.id === requesterId;
  const has = (p) => !isRequester && user.permissions.includes(p);
  const coordinator = has('review.coordinate');
  const auditor = has('review.audit');
  // Người xác nhận bản ký chỉ cần thấy hồ sơ đã qua rà soát.
  const confirmer = has(confirmPermission(docType)) && ['DAT_YEU_CAU', 'DA_KY_DUYET', 'KHONG_DUYET', 'HOAN_TAT'].includes(status);
  const reviewer = !isRequester && parts.some((p) => eligible(user, p.part, docType, p.roleCode));
  return { isRequester, coordinator, auditor, reviewer, confirmer, canView: isRequester || coordinator || auditor || reviewer || confirmer };
}

// Bộ tệp của một vòng: bản mới nhất của người đề xuất theo từng tên tệp, mang sang vòng sau.
function fileSet(files, round) {
  const latest = new Map();
  const own = files.filter((f) => f.kind === 'REQUESTER' && f.round <= round).sort((a, b) => a.round - b.round || a.id - b.id);
  for (const f of own) latest.set(f.name.toLowerCase(), f);
  return [...latest.values()];
}

// Người rà soát sửa bằng Word khi hồ sơ còn mở; bản ký không sửa.
const canEditInWord = (rel, kase, file) => rel.reviewer && OPEN_STATUSES.includes(kase.status)
  && file.kind !== 'SIGNED' && /\.(docx|xlsx)$/i.test(file.name);

// Chuyển tệp của người đề xuất giữa "yêu cầu review" và "liên quan".
const canMoveFile = (rel, kase, file) => file.kind === 'REQUESTER' && OPEN_STATUSES.includes(kase.status)
  && (rel.isRequester || rel.reviewer || rel.coordinator);

const versionLabel = (f) => `v${f.round}.${f.seq}`;

// Người tải lên được gỡ tệp của mình khi tệp chưa được dùng để kết luận hay ký.
function canRemoveFile(userId, kase, file, decisions, requesterFiles) {
  if (file.uploadedBy !== userId) return false;
  if (file.kind === 'SIGNED') return signingOpen(kase) && file.round === kase.round;
  if (!OPEN_STATUSES.includes(kase.status)) return false;
  if (file.kind === 'REVIEWER') return file.visibility === 'INTERNAL' && !decisions.some((d) => d.fileIds.includes(file.id));
  return kase.requesterId === userId && file.round === kase.round && requesterFiles > 1
    && !decisions.some((d) => d.valid && d.round === kase.round);
}

module.exports = {
  canEditInWord, canMoveFile, canRemoveFile,
  CONTRACT_DOCS, CONTRACT_KINDS, KIND_CODES,
  CONFIRM, SUBMIT, confirmPermission, submitPermission, DEAD_SOURCE, DOC_CODES, DOC_TYPES, OPEN_PARTS, OPEN_STATUSES, PART_LABELS, REQUIRED_PARTS, RESULT_STATUS, SLA_HOURS,
  STATUS_LABELS, TALK_STATUSES, aggregate, awaitsFinalCopy, signingOpen, blocksSigning, eligible, fileSet, financeRole, relation, versionLabel,
};
