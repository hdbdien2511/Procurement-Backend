// Ba cấp phê duyệt ngoài hệ thống. Không phụ thuộc DB.
const LEVELS = ['CEO', 'BOARD', 'AGM'];
const LEVEL_LABEL = { CEO: 'CEO', BOARD: 'HĐQT', AGM: 'ĐHĐCĐ' };

// Trả về {code, message} nếu không ghi nhận được, ngược lại {status, level} sau quyết định.
function decide(pack, input) {
  const fail = (code, message) => ({ error: { code, message } });
  if (pack.status !== 'PENDING') return fail('BAD_STATE', 'Gói trình đã có kết quả cuối.');
  if (input.level !== pack.level) return fail('LEVEL_ORDER', `Gói đang chờ ${LEVEL_LABEL[pack.level]}, chưa ghi nhận cấp khác được.`);
  if (input.decision === 'REJECT') {
    if (!input.reason?.trim()) return fail('REASON_REQUIRED', 'Cần nhập lý do từ chối.');
    if (input.returnTo === 'DIVISION' && !input.divisions?.length) return fail('DIVISION_REQUIRED', 'Chọn Phòng ban phải làm lại.');
    return { status: 'REJECTED', level: pack.level };
  }
  const next = LEVELS[LEVELS.indexOf(pack.level) + 1];
  return next ? { status: 'PENDING', level: next } : { status: 'APPROVED', level: pack.level };
}

// Vai trò cấp cao (mã trùng mã cấp) chỉ ghi được cấp mình. Người có quyền qua vai trò khác (FAD) ghi được mọi cấp.
function mayDecide({ roles = [], rolePerms = {} }, level) {
  const other = roles.some((r) => !LEVELS.includes(r) && (rolePerms[r] || []).includes('budget_package.decide'));
  return other || roles.includes(level);
}

module.exports = { LEVELS, LEVEL_LABEL, decide, mayDecide };
