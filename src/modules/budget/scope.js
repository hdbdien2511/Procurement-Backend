// Phạm vi được giao và giải trình biến động. Không phụ thuộc DB.

// assignment: {costCode} hoặc {budgetLevel}. line: {costCode, budgetLevel}.
const inScope = (assignments, line) => assignments.some((a) => (a.costCode ? a.costCode === line.costCode : a.budgetLevel === line.budgetLevel));

// Việc đã giao cho người khác có dòng trùng với phần sắp giao. levels: Map mã chi phí -> Main Item.
function clashes(assignments, next, levels) {
  const levelOf = (a) => (a.costCode ? levels.get(a.costCode) : a.budgetLevel);
  return assignments.filter((a) => a.userId !== next.userId && levelOf(a) && levelOf(a) === levelOf(next) && (!a.costCode || !next.costCode));
}

const overlapping = (assignments, next, levels) => clashes(assignments, next, levels)[0];

// Danh sách việc giới hạn người dùng, hoặc null nếu được sửa cả phiếu:
// phiếu chưa giao việc, hoặc người dùng là người giao việc, FAD.
function restrictionOf(assignments, user) {
  if (!assignments.length) return null;
  if (['budget_plan.assign', 'budget_plan.apply'].some((p) => user.permissions.includes(p))) return null;
  return assignments.filter((a) => a.userId === user.id);
}

// Quyền có việc phải xem cả phiếu: giao việc, duyệt, áp dụng, điều hành kỳ, gói trình.
const OVERSIGHT = ['budget_plan.assign', 'budget_plan.apply', 'budget_plan.approve', 'budget_cycle.manage', 'budget_package.manage', 'budget_package.decide'];

// Phạm vi được XEM: chỉ người lập được ủy quyền bị giới hạn. named: được chỉ định đích danh trong luồng.
function viewRestrictionOf(assignments, user, named = false) {
  if (named || !user.permissions.includes('budget_plan.edit') || OVERSIGHT.some((p) => user.permissions.includes(p))) return null;
  return restrictionOf(assignments, user);
}

// Phòng ban được lập đề nghị điều chỉnh, null là mọi Phòng ban. Khớp assertDivision: ủy quyền không mở thêm quyền lập.
const createDivisions = (user) => (user.readAll ? null : user.divisions);

// So tổng từng mã chi phí với thực chi năm trước. actuals: Map mã -> số tiền VND.
// forecast: Map mã -> {amount, notes} là số FAD đã phát hành, null nếu phiếu không lập từ forecast.
function compare(lines, actuals, variancePct, forecast = null) {
  const planned = new Map();
  for (const l of lines) planned.set(l.costCode, (planned.get(l.costCode) || 0) + l.amount);
  return [...planned].map(([costCode, amount]) => {
    const actual = actuals.get(costCode) || 0;
    const changePct = actual > 0 ? Math.round(((amount - actual) / actual) * 1000) / 10 : null;
    const fad = forecast?.get(costCode);
    // Có forecast: chỉ giải trình phần khác số FAD hoặc mã mới. Không có: mã mới hoặc tăng quá ngưỡng.
    const needsNote = forecast
      ? !fad || Math.round(amount) !== Math.round(fad.amount)
      : changePct === null || changePct > variancePct;
    return { costCode, planned: amount, actual, changePct, needsNote, ...(forecast ? { forecast: fad?.amount ?? null, fadNotes: fad?.notes || [] } : {}) };
  });
}

// Mã FAD đã đưa vào mà phiếu không còn dòng nào. reasons: {mã: lý do bỏ}. only: lọc theo phạm vi.
function removedRows(lines, forecast, reasons = {}, levels = new Map(), only = () => true) {
  const kept = new Set(lines.map((l) => l.costCode));
  return [...(forecast || [])]
    .filter(([costCode]) => !kept.has(costCode) && only({ costCode, budgetLevel: levels.get(costCode) }))
    .map(([costCode, fad]) => ({ costCode, removed: true, planned: 0, forecast: fad.amount, needsNote: true, note: reasons[costCode]?.trim() || '' }));
}

// Số thứ tự (từ 1) các dòng phải giải trình mà còn trống. only: lọc theo phạm vi.
// Diễn giải chép nguyên của FAD không tính là giải trình cho số đã đổi.
function missingNotes(lines, rows, only = () => true) {
  const needed = new Map(rows.filter((r) => r.needsNote).map((r) => [r.costCode, r.fadNotes || []]));
  return lines.flatMap((l, i) => {
    if (!needed.has(l.costCode) || !only(l)) return [];
    const note = l.justification?.trim();
    return !note || needed.get(l.costCode).includes(note) ? [i + 1] : [];
  });
}

module.exports = { clashes, compare, createDivisions, inScope, missingNotes, overlapping, removedRows, restrictionOf, viewRestrictionOf };
