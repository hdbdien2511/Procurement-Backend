// Tổng hợp toàn công ty theo Phòng ban và mã chi phí. Không phụ thuộc DB.
const STATUSES = ['DRAFT', 'PENDING', 'RETURNED', 'CHO_KY', 'APPROVED', 'ACTIVE'];

// divisions: [{code, groupName}], plans: [{id, division, status, total}], lines: [{division, costCode, amount}]
function consolidate(divisions, plans, lines) {
  const byDivision = divisions.map((d) => {
    const p = plans.find((x) => x.division === d.code);
    return {
      division: d.code, groupName: d.groupName || null,
      planId: p ? p.id : null, status: p ? p.status : null, total: p ? p.total : 0,
    };
  });
  const totals = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const p of plans) totals[p.status] += p.total;
  const codes = new Map();
  for (const l of lines) codes.set(l.costCode, (codes.get(l.costCode) || 0) + l.amount);
  return {
    byDivision,
    byCostCode: [...codes].map(([costCode, total]) => ({ costCode, total })).sort((a, b) => a.costCode.localeCompare(b.costCode)),
    totals,
    total: plans.reduce((s, p) => s + p.total, 0),
    missing: byDivision.filter((d) => !d.planId).map((d) => d.division),
  };
}

module.exports = { consolidate };
