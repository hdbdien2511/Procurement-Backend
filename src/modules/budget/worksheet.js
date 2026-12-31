const { buildWorksheet } = require('./worksheet-rules');
const { referenceOf } = require('./reference');

// null khi năm của phiếu chưa mở kỳ ngân sách. plan: {id, year, division}.
async function worksheetOf(c, plan) {
  const reference = await referenceOf(c, plan);
  if (!reference) return null;
  const lines = (await c.query(
    `SELECT cost_code AS "costCode", expense_type AS "expenseType", sum(amount)::float8 AS amount
     FROM budget_lines WHERE plan_id = $1 GROUP BY cost_code, expense_type`,
    [plan.id],
  )).rows;
  return buildWorksheet(plan, reference, new Map(lines.map((l) => [`${l.costCode}|${l.expenseType}`, l.amount])));
}

module.exports = { worksheetOf };
