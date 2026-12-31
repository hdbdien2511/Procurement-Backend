// Bảng tham chiếu khi lập ngân sách: mã lấy từ Danh mục, kèm số năm trước. Không phụ thuộc DB.

/*
 * codes: [{costCode, costName, budgetLevel, expenseType, active}].
 * allowed: Set mã của Phòng ban, hoặc undefined khi Phòng ban chưa khai (dùng được mọi mã).
 * actuals: [{costCode, amount}]. prior: [{costCode, expenseType, original, adjust}] của ngân sách năm trước đang hiệu lực.
 * Trả về khối BAU rồi khối NEW, mỗi khối đủ các mã. Thực chi không tách BAU/NEW nên nằm ở khối mặc định của mã.
 * Mã đã ngừng dùng hoặc ngoài danh sách vẫn hiện khi có số năm trước, để tổng không thiếu.
 */
function buildReference(codes, allowed, actuals, prior) {
  const actualOf = new Map(actuals.map((a) => [a.costCode, a.amount]));
  const priorOf = new Map(prior.map((p) => [`${p.costCode}|${p.expenseType || 'BAU'}`, p]));
  return ['BAU', 'NEW'].flatMap((type) => codes.flatMap(({ active, ...c }) => {
    const before = priorOf.get(`${c.costCode}|${type}`);
    const actual = (c.expenseType || 'BAU') === type ? actualOf.get(c.costCode) : undefined;
    const pickable = active && (!allowed || allowed.has(c.costCode));
    if (!pickable && actual === undefined && !before) return [];
    return [{ ...c, expenseType: type, pickable, actual: actual || 0, adjust: before?.adjust || 0, original: before?.original || 0 }];
  }));
}

module.exports = { buildReference };
