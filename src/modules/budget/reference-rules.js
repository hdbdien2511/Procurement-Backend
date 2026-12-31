// Bảng tham chiếu khi lập ngân sách: mã lấy từ Danh mục, kèm số năm trước. Không phụ thuộc DB.

/*
 * codes: [{costCode, costName, budgetLevel, expenseType, active}].
 * allowed: Set mã của Phòng ban, hoặc undefined khi Phòng ban chưa khai (dùng được mọi mã).
 * actuals: [{costCode, amount}]. prior: [{costCode, original, adjust}] của ngân sách năm trước đang hiệu lực.
 * Mã đã ngừng dùng hoặc ngoài danh sách vẫn hiện khi có số năm trước, để tổng không thiếu.
 */
function buildReference(codes, allowed, actuals, prior) {
  const actualOf = new Map(actuals.map((a) => [a.costCode, a.amount]));
  const priorOf = new Map(prior.map((p) => [p.costCode, p]));
  return codes
    .filter((c) => actualOf.has(c.costCode) || priorOf.has(c.costCode) || (c.active && (!allowed || allowed.has(c.costCode))))
    .map(({ active, ...c }) => ({
      ...c,
      pickable: active && (!allowed || allowed.has(c.costCode)),
      actual: actualOf.get(c.costCode) || 0,
      adjust: priorOf.get(c.costCode)?.adjust || 0,
      original: priorOf.get(c.costCode)?.original || 0,
    }));
}

module.exports = { buildReference };
