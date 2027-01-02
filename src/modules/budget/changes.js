// Lịch sử thay đổi số: ghi thêm vào budget_number_changes và đọc theo dòng hoặc cả Phòng ban.
const { z } = require('zod');
const { entriesOf } = require('../audit/index');
const { assertViewDivision, can, requirePermission } = require('../identity/index');
const { history, isNamed } = require('../workflow/index');
const { pool } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { writeXlsx } = require('../../shared/xlsx');
const { fieldKey, lineKey, planChanges, prepareChanges, visibleRows } = require('./change-rules');
const { STEPS, currentStep } = require('./progress-rules');
const { assignmentsOf, fadForecast, loadLines, loadPlan, seesDrafts } = require('./repo');
const { inScope, viewRestrictionOf } = require('./scope');

// Vai trò ghi vào lịch sử: vai trò của người sửa hợp với bước đang ở.
const STEP_ROLES = {
  1: ['FAD_BUDGET'], 2: ['FAD_BUDGET'], 3: ['BUDGET_OWNER', 'REQUESTER'], 4: ['REQUESTER', 'BUDGET_OWNER'], 5: ['BUDGET_OWNER', 'REQUESTER'],
  6: ['FAD_BUDGET'], 7: ['BUDGET_OWNER'], 8: ['GROUP_DIRECTOR'],
};
const ANY_ROLE = ['FAD_BUDGET', 'FAD_BUDGET_APPROVER', 'REQUESTER', 'BUDGET_OWNER', 'GROUP_DIRECTOR'];
const roleOf = (user, step) => [...(STEP_ROLES[step] || []), ...ANY_ROLE].find((r) => user.roles.includes(r)) || user.roles[0] || null;

const sameLine = (a, b) => a.costCode === b.costCode && a.expenseType === b.expenseType && a.item === b.item;

/*
 * Ghi các số vừa đổi, gọi trong giao dịch của người lưu, sau khi đã biết số cũ và số mới.
 * changes: [{costCode, expenseType = 'BAU', item = '', field = 'amount', oldValue, newValue, reason, enteredBy}].
 * enteredBy: người nhập số cũ, dùng khi lịch sử chưa biết. reason: lý do chung cho cả lần lưu.
 * Sửa số của người khác mà thiếu lý do thì ném CHANGE_REASON_REQUIRED, err.details liệt kê dòng thiếu.
 * enforce: false chỉ dùng cho chỗ tạo mới cả phiếu. Trả về số dòng lịch sử đã ghi.
 */
async function recordChanges(c, { year, division, planId = null, step = null, round = null, user, role = null, changes, reason = null, enforce = true }) {
  if (!changes.length) return 0;
  const known = await c.query(
    `SELECT DISTINCT ON (cost_code, expense_type, item, field)
            cost_code AS "costCode", expense_type AS "expenseType", item, field, actor_id AS "actorId", new_value AS "value"
     FROM budget_number_changes WHERE year = $1 AND division = $2 AND cost_code = ANY($3)
     ORDER BY cost_code, expense_type, item, field, id DESC`,
    [year, division, [...new Set(changes.map((x) => x.costCode))]],
  );
  const last = new Map(known.rows.map((r) => [fieldKey(r), r]));
  const { rows, missing } = prepareChanges(changes, { last, userId: user.id, reason, enforce });
  if (missing.length) {
    const codes = [...new Set(missing.map((m) => m.costCode))].join(', ');
    const err = new HttpError(400, 'CHANGE_REASON_REQUIRED', `Cần ghi lý do khi sửa số do người khác nhập: ${codes}.`);
    // Một dòng chỉ hỏi lý do một lần, dù đổi nhiều ô.
    const lines = [...new Map(missing.map((m) => [JSON.stringify([m.costCode, m.expenseType, m.item]), m])).values()];
    err.details = lines.map((m) => ({
      costCode: m.costCode, expenseType: m.expenseType, item: m.item, field: m.field, oldValue: m.oldValue, newValue: m.newValue,
    }));
    throw err;
  }
  if (!rows.length) return 0;
  let atStep = step;
  let atRound = round;
  if (planId && atStep === null) {
    const plan = await loadPlan(c, planId);
    const no = currentStep({
      plan: { status: plan.status, fadDraft: plan.fad_draft, flow: plan.flow, stepIndex: plan.step_index },
      assignments: await assignmentsOf(c, planId), edited: true,
    });
    atStep = no <= STEPS.length ? no : null;
  }
  if (planId && atRound === null) atRound = 1 + (await history(c, 'budget_plan', planId)).filter((a) => a.decision === 'RETURN').length;
  const by = role || roleOf(user, atStep);
  const json = (v) => (v === null ? null : JSON.stringify(v));
  for (const r of rows) {
    await c.query(
      `INSERT INTO budget_number_changes (year, division, plan_id, cost_code, expense_type, item, field, actor_id, role, step, round, old_value, new_value, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [year, division, planId, r.costCode, r.expenseType, r.item, r.field, user.id, by, atStep, atRound || 1, json(r.oldValue), json(r.newValue), r.reason],
    );
  }
  return rows.length;
}

/*
 * Đường lưu phiếu: so hai bộ dòng rồi ghi lịch sử. plan: {id, year, division, created_by, from_cycle}.
 * Người nhập số gốc: phiếu từ kỳ là người sửa forecast của mã đó, còn lại là người tạo phiếu.
 */
async function recordPlanChanges(c, plan, before, after, { user, reasons, removedNotes, reason = null, enforce = true }) {
  const editors = new Map();
  if (plan.from_cycle && before.length) {
    const r = await c.query(
      'SELECT cost_code AS "costCode", expense_type AS "expenseType", edited_by AS "by" FROM budget_forecast_lines WHERE year = $1 AND division = $2',
      [plan.year, plan.division],
    );
    for (const x of r.rows) editors.set(lineKey(x), x.by);
  }
  const changes = planChanges(before, after, {
    reasons, removedNotes,
    enteredBy: (costCode, expenseType) => editors.get(lineKey({ costCode, expenseType })) ?? plan.created_by,
  });
  return recordChanges(c, { year: plan.year, division: plan.division, planId: plan.id, user, changes, reason, enforce });
}

const livePlan = async (c, year, division) => (await c.query(
  "SELECT * FROM budget_plans WHERE year = $1 AND division = $2 AND status <> 'CANCELLED' ORDER BY id DESC LIMIT 1", [year, division],
)).rows[0] || null;

// Các lần GĐNV gửi phiếu đi. Luồng không có bước GĐNV thì tính lần nộp.
async function sendsOf(c, plan) {
  const approvals = await history(c, 'budget_plan', plan.id);
  if ((plan.flow || []).some((s) => s.role === 'BUDGET_OWNER') || approvals.some((a) => a.step === 'BUDGET_OWNER')) {
    return approvals.filter((a) => a.step === 'BUDGET_OWNER' && ['APPROVE', 'EXTERNAL_CONFIRM'].includes(a.decision))
      .map((a) => ({ at: a.createdAt, actorName: a.actorName, role: 'BUDGET_OWNER' }));
  }
  const submits = await entriesOf(c, 'budget_plan', plan.id, ['PLAN_SUBMIT']);
  const names = new Map((await c.query('SELECT id, full_name FROM public_users WHERE id = ANY($1)', [submits.map((s) => s.actorId)])).rows
    .map((u) => [u.id, u.full_name]));
  return submits.map((s) => ({ at: s.createdAt, actorName: names.get(s.actorId) || '' }));
}

const shortName = (name) => String(name || '').replace(/\s*\(.*\)$/, '');

// Dữ liệu lịch sử của một Phòng ban theo quyền xem của người gọi.
async function historyOf(c, user, { year, division }) {
  const plan = await livePlan(c, year, division);
  if (!plan || !isNamed(plan.flow, user)) assertViewDivision(user, division);
  if (plan?.fad_draft && !seesDrafts(user)) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu dự toán.');
  const limit = plan ? viewRestrictionOf(await assignmentsOf(c, plan.id), user, isNamed(plan.flow, user)) : null;
  const catalog = new Map((await c.query('SELECT code, name, budget_level AS "budgetLevel" FROM public_cost_codes')).rows.map((x) => [x.code, x]));
  const seen = (x) => !limit || inScope(limit, { costCode: x.costCode, budgetLevel: catalog.get(x.costCode)?.budgetLevel });

  const stored = (await c.query(
    `SELECT n.id, n.cost_code AS "costCode", n.expense_type AS "expenseType", n.item, n.field, n.actor_id AS "actorId",
            u.full_name AS "actorName", n.role, n.step, n.round, n.old_value AS "oldValue", n.new_value AS "newValue",
            n.reason, n.created_at AS "createdAt", (n.step BETWEEN 3 AND 5) AS internal
     FROM budget_number_changes n JOIN public_users u ON u.id = n.actor_id
     WHERE n.year = $1 AND n.division = $2 ORDER BY n.id`,
    [year, division],
  )).rows.filter(seen);
  const fad = (can(user, 'budget_cycle.manage') || can(user, 'budget_plan.apply')) && !user.divisions.includes(division);
  const { entries, unsent } = visibleRows(stored, { fad, sends: fad && plan ? await sendsOf(c, plan) : [] });

  // Chưa phát hành thì chưa có "số FAD phát hành".
  const forecast = plan && !plan.fad_draft ? await fadForecast(c, plan) : null;
  const lines = new Map();
  const lineOf = (x) => {
    const key = lineKey(x);
    if (!lines.has(key)) {
      const info = catalog.get(x.costCode);
      lines.set(key, {
        costCode: x.costCode, expenseType: x.expenseType, item: x.item, name: info?.name || null, budgetLevel: info?.budgetLevel || null,
        fad: forecast?.get(x.costCode)?.amount ?? null, current: null, previous: null, changed: false,
      });
    }
    return lines.get(key);
  };
  for (const l of plan ? (await loadLines(c, plan.id)).filter(seen) : []) {
    const line = lineOf({ costCode: l.costCode, expenseType: l.expenseType || 'BAU', item: l.projectCode || '' });
    line.current = (line.current || 0) + l.amount;
  }
  for (const e of entries.filter((x) => x.field === 'amount')) {
    const line = lineOf(e);
    line.previous = e.oldValue;
    line.changed = line.changed || e.oldValue !== null;
  }
  // FAD chưa được gửi thì vẫn thấy số cũ.
  for (const line of lines.values()) {
    const key = fieldKey({ ...line, field: 'amount' });
    if (unsent.has(key)) line.current = unsent.get(key);
  }
  return {
    year, division,
    lines: [...lines.values()].sort((a, b) => a.costCode.localeCompare(b.costCode) || a.expenseType.localeCompare(b.expenseType) || a.item.localeCompare(b.item)),
    entries: entries.reverse().map((e) => ({
      id: e.id, costCode: e.costCode, expenseType: e.expenseType, item: e.item, field: e.field, at: e.createdAt,
      actorName: shortName(e.actorName), role: e.role, step: e.step, round: e.round,
      oldValue: e.oldValue, newValue: e.newValue, reason: e.reason,
    })),
  };
}

const COLUMNS = [
  ['Thời điểm', 20], ['Người', 24], ['Vai trò', 18], ['Bước', 22], ['Vòng', 8], ['Mã chi phí', 14], ['BAU/NEW', 10], ['Hạng mục', 24],
  ['Nội dung', 14], ['Số cũ', 18], ['Số mới', 18], ['Lý do', 48],
].map(([header, width]) => ({ header, width }));

const FIELDS = { amount: 'Số tiền', justification: 'Diễn giải', payForecast: 'Ước thanh toán', manualEstimate: 'Số ước nhập tay', outlook1: 'Định hướng năm 1', outlook2: 'Định hướng năm 2', outlook3: 'Định hướng năm 3' };
const fieldName = (f) => (f.startsWith('item:') ? `Dòng chi tiết ${f.slice(5)}` : FIELDS[f] || f);

function historyFile(data) {
  const when = (v) => new Date(v).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  const rows = data.entries.map((e) => [
    when(e.at), e.actorName, e.role, STEPS[e.step - 1] ? `${e.step}. ${STEPS[e.step - 1].job}` : '', e.round, e.costCode, e.expenseType, e.item,
    fieldName(e.field), e.oldValue, e.newValue, e.reason,
  ]);
  return {
    name: `lich-su-so-${data.division}-${data.year}.xlsx`,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    contentBase64: writeXlsx(`${data.division} ${data.year}`, COLUMNS, rows).toString('base64'),
  };
}

const query = z.object({
  year: z.coerce.number().int(),
  division: z.string().min(1).max(50),
  costCode: z.string().max(30).optional(),
  expenseType: z.string().max(10).optional(),
  item: z.string().max(100).optional(),
  format: z.enum(['json', 'xlsx']).optional(),
});

// Đăng ký trước '/:id'. Có costCode thì chỉ trả một dòng, không có thì cả Phòng ban.
function registerHistory(router) {
  router.get('/history', requirePermission('budget_plan.view'), h(async (req, res) => {
    const q = query.parse(req.query);
    const data = await historyOf(pool, req.user, q);
    if (q.costCode) {
      const wanted = (x) => sameLine(x, { costCode: q.costCode, expenseType: q.expenseType ?? x.expenseType, item: q.item ?? x.item });
      data.lines = data.lines.filter(wanted);
      data.entries = data.entries.filter(wanted);
    }
    res.json(q.format === 'xlsx' ? historyFile(data) : data);
  }));
}

module.exports = { recordChanges, recordPlanChanges, registerHistory };
