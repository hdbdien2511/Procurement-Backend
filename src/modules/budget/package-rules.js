// Ba cấp phê duyệt ngoài hệ thống. Không phụ thuộc DB.
const LEVELS = ['CEO', 'BOARD', 'AGM'];
const LEVEL_LABEL = { CEO: 'CEO', BOARD: 'HĐQT', AGM: 'ĐHĐCĐ' };

// Phiếu chưa sẵn sàng để trình: Phòng ban đó được tính là còn thiếu.
const UNREADY_STATUSES = ['DRAFT', 'PENDING', 'RETURNED', 'CHO_KY', 'REJECTED'];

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

// So hai gói trình theo Phòng ban, mã chi phí, BAU/NEW. Chỉ trả về dòng có số khác nhau.
function diffPackages(before, after) {
  const sums = (snapshot) => {
    const map = new Map();
    for (const plan of snapshot) {
      for (const l of plan.lines) {
        const key = JSON.stringify([plan.division, l.costCode, l.expenseType || 'BAU']);
        const row = map.get(key) || { division: plan.division, costCode: l.costCode, costName: l.costName || null, expenseType: l.expenseType || 'BAU', amount: 0 };
        row.amount += l.amount;
        map.set(key, row);
      }
    }
    return map;
  };
  const old = sums(before);
  const now = sums(after);
  const total = (map) => [...map.values()].reduce((s, r) => s + r.amount, 0);
  const rows = [...new Set([...old.keys(), ...now.keys()])].sort().flatMap((key) => {
    const { amount: _skip, ...info } = now.get(key) || old.get(key);
    const from = old.get(key)?.amount ?? null;
    const to = now.get(key)?.amount ?? null;
    return from === to ? [] : [{ ...info, from, to, diff: (to || 0) - (from || 0) }];
  });
  return { rows, from: total(old), to: total(now), diff: total(now) - total(old) };
}

module.exports = { LEVELS, LEVEL_LABEL, UNREADY_STATUSES, decide, diffPackages, mayDecide };
