// Truy vấn dùng chung trong module ngân sách.
const { actorsOf } = require('../audit/index');
const { HttpError } = require('../../shared/http');
const { compare, missingNotes } = require('./scope');

const EDIT_ACTIONS = ['PLAN_CREATE', 'PLAN_CLONE', 'PLAN_IMPORT', 'PLAN_UPDATE', 'PLAN_SUBMIT'];
const EDITABLE = ['DRAFT', 'RETURNED'];

async function loadPlan(c, id, forUpdate = false) {
  const r = await c.query(`SELECT * FROM budget_plans WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu dự toán.');
  return r.rows[0];
}

async function loadLines(c, planId) {
  const r = await c.query(
    `SELECT id, cost_code AS "costCode", cost_center AS "costCenter", project_code AS "projectCode",
            amount::float8 AS amount, currency, fx_rate::float8 AS "fxRate", original_amount::float8 AS "originalAmount",
            expense_type AS "expenseType", monthly::float8[] AS months, attributes, justification,
            (SELECT name FROM public_cost_codes WHERE code = cost_code) AS "costName",
            (SELECT budget_level FROM public_cost_codes WHERE code = cost_code) AS "budgetLevel",
            (SELECT consult_group FROM public_cost_codes WHERE code = cost_code) AS "consultGroup"
     FROM budget_lines WHERE plan_id = $1 ORDER BY id`,
    [planId],
  );
  return r.rows;
}

const editorIds = (c, planId) => actorsOf(c, 'budget_plan', planId, EDIT_ACTIONS);

// Người không được tự duyệt. Phiếu do phát hành kỳ tạo ra thì người phát hành không tính là người lập.
const creatorsOf = async (c, plan) => [...(plan.from_cycle ? [] : [plan.created_by]), ...(await editorIds(c, plan.id))];

// Việc đang giao (chưa thu hồi) của một phiếu.
async function assignmentsOf(c, planId) {
  const r = await c.query(
    `SELECT a.id, a.user_id AS "userId", a.budget_level AS "budgetLevel", a.cost_code AS "costCode",
            to_char(a.due_at, 'YYYY-MM-DD') AS "dueAt", a.submitted_at AS "submittedAt",
            (SELECT full_name FROM public_users WHERE id = a.user_id) AS "userName"
     FROM budget_assignments a WHERE a.plan_id = $1 AND a.revoked_at IS NULL ORDER BY a.id`,
    [planId],
  );
  return r.rows;
}

// So sánh với thực chi năm trước. null khi năm chưa mở kỳ hoặc chưa nạp thực chi năm trước.
async function comparison(c, plan, lines) {
  const cycle = (await c.query('SELECT variance_pct::float8 AS pct, deadlines FROM budget_cycles WHERE year = $1', [plan.year])).rows[0];
  if (!cycle) return null;
  const loaded = (await c.query('SELECT 1 FROM budget_actuals WHERE year = $1 LIMIT 1', [plan.year - 1])).rowCount > 0;
  if (!loaded) return { variancePct: cycle.pct, deadlines: cycle.deadlines, rows: null };
  const actuals = (await c.query(
    'SELECT cost_code, sum(amount)::float8 AS amount FROM budget_actuals WHERE year = $1 AND division = $2 GROUP BY cost_code',
    [plan.year - 1, plan.division],
  )).rows;
  const rows = compare(lines, new Map(actuals.map((a) => [a.cost_code, a.amount])), cycle.pct);
  return { variancePct: cycle.pct, deadlines: cycle.deadlines, rows };
}

async function assertNotes(c, plan, lines, only) {
  const info = await comparison(c, plan, lines);
  if (!info?.rows) return;
  const missing = missingNotes(lines, info.rows, only);
  if (missing.length) {
    throw new HttpError(400, 'NOTE_REQUIRED',
      `Cần diễn giải cho dòng ${missing.join(', ')}: lệch quá ${info.variancePct}% so với thực chi năm trước hoặc là mã mới.`);
  }
}

module.exports = { EDITABLE, assertNotes, assignmentsOf, comparison, creatorsOf, editorIds, loadLines, loadPlan };
