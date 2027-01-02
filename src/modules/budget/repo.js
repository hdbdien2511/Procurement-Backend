// Truy vấn dùng chung trong module ngân sách.
const { actorsOf } = require('../audit/index');
const { can } = require('../identity/index');
const { HttpError } = require('../../shared/http');
const { compare, missingNotes, removedRows } = require('./scope');
const { lockedError } = require('./cycle-rules');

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

async function snapshotPlan(c, planId, userId, reason) {
  const lines = await loadLines(c, planId);
  await c.query(
    `INSERT INTO budget_plan_versions (plan_id, version, reason, lines, total, created_by)
     VALUES ($1, (SELECT COALESCE(MAX(version), 0) + 1 FROM budget_plan_versions WHERE plan_id = $1), $2, $3, $4, $5)`,
    [planId, reason, JSON.stringify(lines), lines.reduce((s, l) => s + l.amount, 0), userId],
  );
}

const cycleLocked = async (c, year) => (await c.query(
  "SELECT 1 FROM budget_cycles WHERE year = $1 AND status = 'CLOSED'", [year],
)).rowCount > 0;

// Chặn ghi vào năm đã khóa kỳ. Trả về true khi năm đã khóa và người này được sửa.
async function assertYearOpen(c, year, user) {
  const locked = await cycleLocked(c, year);
  const problem = locked && lockedError('CLOSED', can(user, 'budget_locked.edit'));
  if (problem) throw new HttpError(409, problem.code, problem.message);
  return locked;
}

// Số đã trình cấp cao không được đổi cho đến khi bị từ chối.
async function assertNotPackaged(c, planId) {
  const found = (await c.query(
    `SELECT version FROM budget_packages
     WHERE status IN ('PENDING','APPROVED') AND snapshot @> jsonb_build_array(jsonb_build_object('planId', $1::int))`,
    [planId],
  )).rows[0];
  if (found) throw new HttpError(409, 'IN_PACKAGE', `Phiếu đang nằm trong gói trình v${found.version}, không sửa được.`);
}

// Bản nháp của FAD chỉ người quản lý kỳ ngân sách thấy, cho đến khi phát hành.
const seesDrafts = (user) => can(user, 'budget_cycle.manage');

async function assertVisible(c, user, planId) {
  const r = await c.query('SELECT fad_draft FROM budget_plans WHERE id = $1', [planId]);
  if (r.rows[0]?.fad_draft && !seesDrafts(user)) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu dự toán.');
}

// Bản nháp đang nằm trong yêu cầu phát hành chờ duyệt thì khóa số, để người duyệt xem đúng số sẽ phát hành.
const awaitingPublish = async (c, plan) => (await c.query(
  "SELECT 1 FROM budget_cycles WHERE year = $1 AND publish_request->'divisions' ? $2",
  [plan.year, plan.division],
)).rowCount > 0;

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

// Số FAD forecast đã phát hành theo mã, hoặc null. Chỉ phiếu sinh từ kỳ mới so với forecast.
async function fadForecast(c, plan) {
  if (!plan.from_cycle) return null;
  // FAD đã chỉnh số sau phát hành thì so với số đã chỉnh.
  if (plan.baseline) return new Map(Object.entries(plan.baseline));
  const r = await c.query(
    `SELECT cost_code, sum(amount)::float8 AS amount, array_remove(array_agg(note), NULL) AS notes
     FROM budget_forecast_lines WHERE year = $1 AND division = $2 AND NOT excluded AND amount > 0 GROUP BY cost_code`,
    [plan.year, plan.division],
  );
  return r.rowCount ? new Map(r.rows.map((x) => [x.cost_code, { amount: x.amount, notes: x.notes }])) : null;
}

// Lấy số FAD vừa chỉnh làm mốc mới. Phiếu không lập từ forecast thì không đổi.
async function rebaseline(c, plan, lines) {
  if (!await fadForecast(c, plan)) return;
  const baseline = {};
  for (const l of lines) {
    const b = (baseline[l.costCode] ||= { amount: 0, notes: [] });
    b.amount += l.amount;
    if (l.justification) b.notes.push(l.justification);
  }
  await c.query('UPDATE budget_plans SET baseline = $2 WHERE id = $1', [plan.id, JSON.stringify(baseline)]);
}

// So sánh với forecast của FAD và thực chi năm trước. null khi năm chưa mở kỳ.
async function comparison(c, plan, lines, only) {
  const cycle = (await c.query('SELECT variance_pct::float8 AS pct, deadlines FROM budget_cycles WHERE year = $1', [plan.year])).rows[0];
  if (!cycle) return null;
  const forecast = await fadForecast(c, plan);
  const loaded = (await c.query('SELECT 1 FROM budget_actuals WHERE year = $1 LIMIT 1', [plan.year - 1])).rowCount > 0;
  if (!loaded && !forecast) return { variancePct: cycle.pct, deadlines: cycle.deadlines, rows: null };
  const actuals = (await c.query(
    'SELECT cost_code, sum(amount)::float8 AS amount FROM budget_actuals WHERE year = $1 AND division = $2 GROUP BY cost_code',
    [plan.year - 1, plan.division],
  )).rows;
  const rows = compare(lines, new Map(actuals.map((a) => [a.cost_code, a.amount])), cycle.pct, forecast);
  if (!forecast) return { variancePct: cycle.pct, deadlines: cycle.deadlines, rows, hasForecast: false };
  const levels = new Map((await c.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
  const removed = removedRows(lines, forecast, plan.removed_notes || {}, levels, only);
  // Số mốc của từng mã trong phạm vi người xem, để màn nhập biết mã nào vừa bị bỏ.
  const marks = Object.fromEntries([...forecast].filter(([costCode]) => !only || only({ costCode, budgetLevel: levels.get(costCode) }))
    .map(([costCode, f]) => [costCode, f.amount]));
  return {
    variancePct: cycle.pct, deadlines: cycle.deadlines, rows: [...rows, ...removed], hasForecast: true,
    forecast: marks, removedNotes: plan.removed_notes || {},
  };
}

async function assertNotes(c, plan, lines, only) {
  const info = await comparison(c, plan, lines, only);
  if (!info?.rows) return;
  const silent = info.rows.filter((r) => r.removed && !r.note).map((r) => r.costCode);
  if (silent.length) throw new HttpError(400, 'NOTE_REQUIRED', `Cần ghi lý do bỏ mã ${silent.join(', ')} đã có trong forecast của FAD.`);
  const missing = missingNotes(lines, info.rows, only);
  if (missing.length) {
    const why = info.hasForecast ? 'khác số FAD forecast hoặc là mã mới, ghi lý do của Phòng ban thay cho diễn giải của FAD' : `tăng quá ${info.variancePct}% so với thực chi năm trước hoặc là mã mới`;
    throw new HttpError(400, 'NOTE_REQUIRED', `Cần diễn giải cho dòng ${missing.join(', ')}: ${why}.`);
  }
}

module.exports = { assertYearOpen, cycleLocked, awaitingPublish, assertVisible, seesDrafts, EDITABLE, assertNotPackaged, snapshotPlan, assertNotes, assignmentsOf, comparison, rebaseline, creatorsOf, editorIds, loadLines, loadPlan, fadForecast };
