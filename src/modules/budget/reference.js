const { activeCodes } = require('../catalog/index');
const { buildReference } = require('./reference-rules');

// null khi năm của phiếu chưa mở kỳ ngân sách.
async function referenceOf(c, plan) {
  if (!(await c.query('SELECT 1 FROM budget_cycles WHERE year = $1', [plan.year])).rowCount) return null;
  const year = plan.year - 1;
  const codes = (await c.query(
    `SELECT code AS "costCode", name AS "costName", budget_level AS "budgetLevel", expense_type AS "expenseType", active
     FROM public_cost_codes
     ORDER BY (SELECT sort_order FROM public_main_items WHERE name = budget_level) NULLS LAST, budget_level NULLS LAST, code`,
  )).rows;
  const { allowed } = await activeCodes(c);
  const actuals = (await c.query(
    'SELECT cost_code AS "costCode", sum(amount)::float8 AS amount FROM budget_actuals WHERE year = $1 AND division = $2 GROUP BY cost_code',
    [year, plan.division],
  )).rows;
  const { months } = (await c.query(
    'SELECT count(DISTINCT month)::int AS months FROM budget_actuals WHERE year = $1 AND division = $2 AND amount <> 0',
    [year, plan.division],
  )).rows[0];
  const prior = (await c.query(
    `SELECT l.cost_code AS "costCode", l.expense_type AS "expenseType",
            COALESCE(SUM(CASE WHEN g.type = 'APPROVE' THEN g.amount END), 0)::float8 AS original,
            COALESCE(SUM(CASE g.type WHEN 'ADJUST_IN' THEN g.amount WHEN 'ADJUST_OUT' THEN -g.amount END), 0)::float8 AS adjust
     FROM budget_lines l
     JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
     JOIN budget_ledger g ON g.line_id = l.id
     WHERE p.year = $1 AND p.division = $2
     GROUP BY l.cost_code, l.expense_type`,
    [year, plan.division],
  )).rows;
  return { months, rows: buildReference(codes, allowed.get(plan.division), actuals, prior) };
}

module.exports = { referenceOf };
