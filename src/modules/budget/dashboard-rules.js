// Chỉ số theo dõi kỳ ngân sách (mục 6 quy trình). Không phụ thuộc DB.
const { inScope } = require('./scope');

const SUBMITTED = ['PENDING', 'APPROVED', 'ACTIVE'];
const TOP = 5;

const sum = (list, of) => list.reduce((s, x) => s + of(x), 0);
const pct = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 1000) / 10 : null);

/*
 * plans: [{id, division, status, lines, actuals, missingNotes, evidence, assignments, restriction}].
 * lines: [{costCode, budgetLevel, amount}]. actuals: [{costCode, budgetLevel, amount}] năm trước.
 * restriction: danh sách việc giới hạn người xem, null khi xem được cả phiếu.
 */
function summarize(plans) {
  const items = new Map();
  const add = (line, field) => {
    const name = line.budgetLevel || line.costCode;
    const item = items.get(name) || { name, planned: 0, actual: 0 };
    item[field] += line.amount;
    items.set(name, item);
  };
  const rows = plans.map((p) => {
    const seen = (l) => !p.restriction || inScope(p.restriction, l);
    const lines = p.lines.filter(seen);
    const actuals = p.actuals.filter(seen);
    lines.forEach((l) => add(l, 'planned'));
    actuals.forEach((l) => add(l, 'actual'));
    const total = sum(lines, (l) => l.amount);
    const actual = sum(actuals, (l) => l.amount);
    return {
      id: p.id, division: p.division, status: p.status, total, actual, changePct: pct(total, actual),
      missingNotes: p.missingNotes, evidence: p.evidence,
      parts: p.assignments.length, partsSubmitted: p.assignments.filter((a) => a.submittedAt).length,
    };
  });
  const changes = [...items.values()].map((i) => ({ ...i, diff: i.planned - i.actual }));
  const total = sum(rows, (r) => r.total);
  const actual = sum(rows, (r) => r.actual);
  return {
    rows, total, actual, changePct: pct(total, actual),
    submitted: rows.filter((r) => SUBMITTED.includes(r.status)).length,
    returned: rows.filter((r) => ['RETURNED', 'REJECTED'].includes(r.status)).length,
    missingNotes: sum(rows, (r) => r.missingNotes),
    withoutEvidence: rows.filter((r) => !r.evidence).length,
    parts: sum(rows, (r) => r.parts),
    partsSubmitted: sum(rows, (r) => r.partsSubmitted),
    up: changes.filter((c) => c.diff > 0).sort((a, b) => b.diff - a.diff).slice(0, TOP),
    down: changes.filter((c) => c.diff < 0).sort((a, b) => a.diff - b.diff).slice(0, TOP),
  };
}

// Góc nhìn theo vai trò (mục 6 quy trình), suy ra từ quyền. Một người có thể có nhiều góc nhìn.
function viewsOf(permissions) {
  const has = (...p) => p.some((x) => permissions.includes(x));
  const fad = has('budget_cycle.manage', 'budget_plan.apply');
  const leader = has('budget_plan.assign');
  const views = [];
  if (fad) views.push('FAD');
  if (leader) views.push('LEADER');
  if (!fad && !leader && has('budget_plan.edit')) views.push('DELEGATE');
  if (!fad && !leader && has('budget_plan.approve')) views.push('DIRECTOR');
  if (!fad && has('budget_package.decide')) views.push('SENIOR');
  return views.length ? views : ['VIEWER'];
}

// Việc được giao cho một người. plans: [{id, division, status, lines, assignments, openNotes}].
function partsOf(plans, userId) {
  return plans.flatMap((p) => p.assignments.filter((a) => a.userId === userId).map((a) => ({
    planId: p.id, division: p.division, status: p.status,
    scope: a.costCode || a.budgetLevel, dueAt: a.dueAt || null, submitted: Boolean(a.submittedAt),
    total: sum(p.lines.filter((l) => inScope([a], l)), (l) => l.amount),
  })));
}

module.exports = { partsOf, summarize, viewsOf };
