// Forecast ngân sách theo Phòng ban: FAD lập, người duyệt rà soát, đồng bộ vào bản nháp phiếu.
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { audit, entriesOf } = require('../audit/index');
const { activeCodes, createOwnedCode } = require('../catalog/index');
const { requirePermission, usersWithPermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { writeXlsx } = require('../../shared/xlsx');
const { namedIds } = require('../workflow/index');
const { roleGateError } = require('./cycle-rules');
const { recordChanges } = require('./changes');
const { mail } = require('./notify');
const { codeErrors } = require('./validate');
const { changePct, compute, groupOf, missingFields, needsNote, notReady, settingsOf, sheetOf, spread } = require('./forecast-rules');
const { addComment, changedSince, markSubmitted, mergeSheet, overrideOf, removeComment, threadsOf, unfixed, wasOf } = require('./forecast-sheet-rules');

const HISTORY = ['FORECAST_GENERATE', 'FORECAST_UPDATE', 'FORECAST_RETURN', 'FORECAST_REJECT'];
const entityId = (year, division) => `${year}-${division}`;

const cycleOf = async (c, id, lock = false) => {
  const cycle = (await c.query(
    `SELECT id, year, status, variance_pct::float8 AS "variancePct", forecast_settings AS settings, publish_request AS request
     FROM budget_cycles WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id],
  )).rows[0];
  if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
  return cycle;
};

const planOf = async (c, year, division) => (await c.query(
  "SELECT id, fad_draft AS \"fadDraft\", status, revision FROM budget_plans WHERE year = $1 AND division = $2 AND status <> 'CANCELLED' ORDER BY id DESC LIMIT 1",
  [year, division],
)).rows[0] || null;

const headerOf = async (c, year, division) => (await c.query(
  `SELECT cost_center AS "costCenter", last_month AS "lastMonth", actual_batch AS "actualBatch", settings, decision,
          decision_reason AS "decisionReason", decided_at AS "decidedAt",
          (SELECT full_name FROM public_users WHERE id = decided_by) AS "decidedBy"
   FROM budget_forecasts WHERE year = $1 AND division = $2`, [year, division],
)).rows[0] || null;

const linesOf = async (c, year, division) => (await c.query(
  `SELECT l.cost_code AS "costCode", l.expense_type AS "expenseType", l.actuals::float8[] AS actuals, l.method, l.months,
          l.rate_pct::float8 AS "ratePct", l.manual_estimate::float8 AS "manualEstimate", l.override_amount::float8 AS override,
          l.estimate::float8 AS estimate, l.amount::float8 AS amount, l.note, l.comment, l.excluded, l.sheet,
          (SELECT budget_level FROM public_cost_codes WHERE code = l.cost_code) AS "mainItem", l.edited_at AS "editedAt", l.edited_by AS "editedById",
          (SELECT full_name FROM public_users WHERE id = l.edited_by) AS "editedBy",
          (SELECT name FROM public_cost_codes WHERE code = l.cost_code) AS name
   FROM budget_forecast_lines l WHERE l.year = $1 AND l.division = $2 ORDER BY l.cost_code, l.expense_type`,
  [year, division],
)).rows;

const latestBatch = async (c, year) => (await c.query(
  'SELECT COALESCE(max(id), 0)::int AS id FROM budget_actual_batches WHERE year = $1', [year],
)).rows[0].id;

// Thực chi năm trước của Phòng ban: tháng cuối có số và 12 số của từng mã.
async function actualsOf(c, year, division) {
  const rows = (await c.query(
    'SELECT cost_code AS "costCode", month, sum(amount)::float8 AS amount FROM budget_actuals WHERE year = $1 AND division = $2 GROUP BY cost_code, month',
    [year, division],
  )).rows;
  const byCode = new Map();
  for (const r of rows) {
    if (!byCode.has(r.costCode)) byCode.set(r.costCode, Array(12).fill(0));
    byCode.get(r.costCode)[r.month - 1] = r.amount;
  }
  // Tháng chỉ có số 0 coi như chưa phát sinh số liệu.
  return { lastMonth: Math.max(0, ...rows.filter((r) => r.amount !== 0).map((r) => r.month)), byCode };
}

// Số của bảng lập ngân sách ngoài thực chi: tiền đã thanh toán, ngân sách năm trước (tệp nạp hoặc ngân sách đã duyệt).
async function extrasOf(c, year, division) {
  const payments = new Map();
  const paid = await c.query(
    'SELECT cost_code AS "costCode", month, sum(amount)::float8 AS amount FROM budget_payments WHERE year = $1 AND division = $2 GROUP BY cost_code, month',
    [year, division],
  );
  for (const r of paid.rows) {
    if (!payments.has(r.costCode)) payments.set(r.costCode, Array(12).fill(0));
    payments.get(r.costCode)[r.month - 1] = r.amount;
  }
  const references = new Map((await c.query(
    'SELECT cost_code AS "costCode", original::float8 AS original, adjustment::float8 AS adjustment, prior_actual::float8 AS "priorActual" FROM budget_references WHERE year = $1 AND division = $2',
    [year, division],
  )).rows.map((r) => [r.costCode, r]));
  const budgets = new Map((await c.query(
    `SELECT l.cost_code AS "costCode", l.expense_type AS "expenseType", sum(l.amount)::float8 AS amount
     FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
     WHERE p.year = $1 AND p.division = $2 GROUP BY l.cost_code, l.expense_type`, [year, division],
  )).rows.map((r) => [`${r.costCode}|${r.expenseType || 'BAU'}`, r.amount]));
  return { payments, references, budgets };
}

const mainItemsOf = async (c) => new Map((await c.query('SELECT code, budget_level AS "mainItem" FROM public_cost_codes')).rows.map((x) => [x.code, x.mainItem]));

// Ghi các dòng đã tính và chép sang bản nháp phiếu để phát hành đúng số đang thấy.
async function save(c, cycle, division, header, lines, userId) {
  const settings = settingsOf(cycle.settings);
  await c.query(
    `INSERT INTO budget_forecasts (year, division, cost_center, last_month, actual_batch, settings)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (year, division) DO UPDATE SET cost_center = $3, last_month = $4, actual_batch = $5, settings = $6`,
    [cycle.year, division, header.costCenter, header.lastMonth, header.actualBatch, JSON.stringify(settings)],
  );
  await c.query('DELETE FROM budget_forecast_lines WHERE year = $1 AND division = $2', [cycle.year, division]);
  const levels = await mainItemsOf(c);
  const computed = lines.map((l) => {
    const r = compute({ ...l, mainItem: levels.get(l.costCode) }, header.lastMonth, settings);
    return { ...l, estimate: r.estimate, amount: r.amount };
  });
  for (const l of computed) {
    await c.query(
      `INSERT INTO budget_forecast_lines (year, division, cost_code, expense_type, actuals, method, months, rate_pct,
         manual_estimate, override_amount, estimate, amount, note, comment, excluded, edited_by, edited_at, sheet)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [cycle.year, division, l.costCode, l.expenseType, l.actuals, l.method || null, l.months || null, l.ratePct ?? null,
        l.manualEstimate ?? null, l.override ?? null, l.estimate, l.amount, l.note?.trim() || null, l.comment?.trim() || null,
        Boolean(l.excluded), l.editedById || null, l.editedAt || null, JSON.stringify(l.sheet || {})],
    );
  }

  let plan = await planOf(c, cycle.year, division);
  if (!plan) {
    const id = (await c.query(
      'INSERT INTO budget_plans (year, division, note, created_by, from_cycle, fad_draft) VALUES ($1,$2,$3,$4,true,true) RETURNING id',
      [cycle.year, division, `Forecast của FAD cho năm ${cycle.year}`, userId],
    )).rows[0].id;
    plan = { id, fadDraft: true };
  }
  await c.query('DELETE FROM budget_lines WHERE plan_id = $1', [plan.id]);
  for (const l of computed.filter((x) => !x.excluded && x.amount > 0)) {
    await c.query(
      `INSERT INTO budget_lines (plan_id, cost_code, cost_center, amount, currency, fx_rate, original_amount, expense_type, monthly, attributes, justification)
       VALUES ($1,$2,$3,$4,'VND',1,$4,$5,$6,'{}',$7)`,
      [plan.id, l.costCode, header.costCenter, l.amount, l.expenseType, spread(l.amount), l.note?.trim() || null],
    );
  }
  await c.query('UPDATE budget_plans SET revision = revision + 1 WHERE id = $1', [plan.id]);
  return computed;
}

// Các số người dùng gõ ngoài số của mã: ước thanh toán, số ước, định hướng, từng dòng chi tiết.
function typedNumbers(l) {
  if (!l) return {};
  const sheet = l.sheet || {};
  const out = { payForecast: sheet.payForecast ?? null, manualEstimate: l.manualEstimate ?? null };
  (sheet.outlook || []).forEach((v, i) => { out[`outlook${i + 1}`] = v ?? null; });
  for (const x of sheet.items || []) out[`item:${x.name}`] = (out[`item:${x.name}`] || 0) + x.amount;
  return out;
}

// Lịch sử sửa số của bảng forecast: bước 1 là FAD lập, bước 2 là đang chờ duyệt phát hành.
// Sửa số do người khác nhập mà thiếu lý do thì recordChanges chặn và hủy cả lần lưu.
async function recordForecast(c, cycle, division, old, saved, user, { reasons = [], enforce = true } = {}) {
  const amountOf = (l) => (!l || l.excluded ? null : l.amount);
  const changes = saved.flatMap((l) => {
    const before = old.get(`${l.costCode}|${l.expenseType}`);
    const base = {
      costCode: l.costCode, expenseType: l.expenseType, enteredBy: before?.editedById ?? null,
      reason: reasons.find((r) => r.costCode === l.costCode && (!r.expenseType || r.expenseType === l.expenseType))?.reason,
    };
    const a = typedNumbers(before);
    const b = typedNumbers(l);
    return [
      { ...base, field: 'amount', oldValue: amountOf(before), newValue: amountOf(l) },
      ...[...new Set([...Object.keys(a), ...Object.keys(b)])].map((field) => ({ ...base, field, oldValue: a[field] ?? null, newValue: b[field] ?? null })),
    ];
  });
  const plan = await planOf(c, cycle.year, division);
  await recordChanges(c, {
    year: cycle.year, division, planId: plan?.id || null, step: cycle.request?.divisions.includes(division) ? 2 : 1, user, changes, enforce,
  });
}

// jsonb không giữ thứ tự khóa nên so theo thứ tự cố định.
const sheetKey = (s) => [s?.payForecast ?? null, s?.basis || '', [0, 1, 2].map((i) => s?.outlook?.[i] ?? null), s?.khoiAmount ?? null,
  s?.khoiFactors || '', s?.khoiComment || '', s?.items || []];

const inputs = (l) => JSON.stringify([l.method || null, l.months || null, l.ratePct ?? null, l.manualEstimate ?? null,
  l.override ?? null, l.note || '', l.comment || '', Boolean(l.excluded), sheetKey(l.sheet)]);

const setSheet = (c, year, division, line, sheet) => c.query(
  'UPDATE budget_forecast_lines SET sheet = $5 WHERE year = $1 AND division = $2 AND cost_code = $3 AND expense_type = $4',
  [year, division, line.costCode, line.expenseType, JSON.stringify(sheet)],
);

// Tính mới hoặc tính lại từ thực chi hiện tại. Giữ nguyên phần người dùng đã nhập.
async function generate(c, cycle, division, userId) {
  const codes = await activeCodes(c);
  if (!codes.divisions.has(division)) throw new HttpError(404, 'NOT_FOUND', `Phòng ban ${division} không có hoặc đã ngừng dùng.`);
  const header = await headerOf(c, cycle.year, division);
  const { lastMonth, byCode } = await actualsOf(c, cycle.year - 1, division);
  const old = new Map((await linesOf(c, cycle.year, division)).map((l) => [`${l.costCode}|${l.expenseType}`, l]));
  const types = codes.expenseTypes;
  const keys = new Map([...byCode.keys()].map((code) => [`${code}|${types.get(code) || 'BAU'}`, code]));
  // Mã có ngân sách năm trước đang hiệu lực cũng đưa vào, dù chưa chi đồng nào.
  const prior = (await c.query(
    `SELECT DISTINCT l.cost_code AS "costCode", l.expense_type AS "expenseType"
     FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
     WHERE p.year = $1 AND p.division = $2`, [cycle.year - 1, division],
  )).rows;
  for (const p of prior) keys.set(`${p.costCode}|${p.expenseType || 'BAU'}`, p.costCode);
  const extra = await extrasOf(c, cycle.year - 1, division);
  for (const code of [...extra.payments.keys(), ...extra.references.keys()]) keys.set(`${code}|${types.get(code) || 'BAU'}`, code);
  for (const [key, l] of old) keys.set(key, l.costCode);

  const lines = [...keys].map(([key, costCode]) => {
    const before = old.get(key);
    return {
      ...(before || {}), costCode, expenseType: key.slice(costCode.length + 1),
      actuals: byCode.get(costCode) && key.endsWith(`|${types.get(costCode) || 'BAU'}`) ? byCode.get(costCode) : Array(12).fill(0),
    };
  });
  if (!lines.length) throw new HttpError(409, 'NO_BASE', `${division} chưa có thực chi năm ${cycle.year - 1}. Bấm Thêm mã để nhập forecast bằng tay.`);
  const costCenter = header?.costCenter || (codes.costCenters.has(division) ? division : [...codes.costCenters].sort()[0]);
  if (!costCenter) throw new HttpError(409, 'NO_COST_CENTER', 'Danh mục chưa có Cost Center đang dùng. Thêm ở Cấu hình, Danh mục.');
  return { header: { costCenter, lastMonth, actualBatch: await latestBatch(c, cycle.year - 1) }, lines };
}

/*
 * Ai sửa được forecast: chưa phát hành và kỳ chưa khóa. Đang chờ duyệt thì người duyệt sửa, người trình không sửa.
 * Trả về {role} hoặc {block}.
 */
async function access(c, cycle, division, user, deps) {
  const plan = await planOf(c, cycle.year, division);
  if (plan && !plan.fadDraft) return { block: 'Đã phát hành cho Phòng ban, sửa trong phiếu.', released: true, plan };
  if (cycle.status === 'CLOSED') return { block: 'Kỳ đã khóa.', plan };
  const pending = cycle.request?.divisions.includes(division);
  if (pending && cycle.request.by === user.id) return { block: 'Đang chờ duyệt. Muốn sửa thì rút lại yêu cầu phát hành.', plan };
  const step = pending ? 'publishRole' : 'draftRole';
  const problem = roleGateError(await deps.flowOptions(c, [division]), user.roles, step, namedIds(user));
  if (problem) return { block: problem.message, plan };
  return { role: pending ? 'approver' : 'preparer', plan };
}

function invalid(codes, head, lines) {
  const errors = lines.filter((l) => l.amount > 0)
    .flatMap((l) => codeErrors(codes, head.division, { costCode: l.costCode, costCenter: head.costCenter }));
  return errors.length ? `${head.division}: ${[...new Set(errors)].join('; ')}` : null;
}

// Tóm tắt forecast của từng Phòng ban trong năm, cho màn kỳ ngân sách và cửa sổ duyệt.
async function summaries(c, cycleId) {
  const { year, variancePct, settings: saved } = await cycleOf(c, cycleId);
  const heads = (await c.query(
    'SELECT division, cost_center AS "costCenter", last_month AS "lastMonth", actual_batch AS "actualBatch", settings, decision, decision_reason AS reason FROM budget_forecasts WHERE year = $1', [year],
  )).rows;
  const codes = await activeCodes(c);
  const batch = await latestBatch(c, year - 1);
  const settings = JSON.stringify(settingsOf(saved));
  const result = new Map();
  for (const head of heads) {
    const lines = (await linesOf(c, year, head.division)).filter((l) => !l.excluded);
    result.set(head.division, {
      lines: lines.filter((l) => l.amount > 0).length,
      total: lines.reduce((s, l) => s + l.amount, 0),
      estimate: lines.reduce((s, l) => s + l.estimate, 0),
      missing: lines.filter((l) => l.amount > 0 && missingFields(l, settingsOf(saved).required, head.lastMonth).length).length,
      over: lines.filter((l) => needsNote(l.amount, l.estimate, variancePct)).length,
      // Mã sai phải chặn ngay ở đây, nếu không Phòng ban nhận phiếu mà không lưu được.
      problem: notReady(head.division, lines, variancePct, settingsOf(saved).required, head.lastMonth)
        || (unfixed(lines).length ? `${head.division}: còn dòng cần sửa chưa đánh dấu đã sửa (${unfixed(lines).join(', ')})` : null)
        || invalid(codes, head, lines),
      stale: head.actualBatch !== batch || JSON.stringify(settingsOf(head.settings)) !== settings,
      decision: head.decision,
      reason: head.reason,
    });
  }
  return result;
}

// Chặn trình và duyệt phát hành khi còn Phòng ban chưa đủ forecast.
async function assertReady(c, cycleId, divisions) {
  const all = await summaries(c, cycleId);
  const problems = divisions.map((d) => (all.has(d) ? all.get(d).problem : `${d}: chưa có forecast`)).filter(Boolean);
  if (problems.length) throw new HttpError(409, 'FORECAST_REQUIRED', `Chưa phát hành được. ${problems.join('; ')}.`);
}

// Bảng lập ngân sách ra Excel: cùng thứ tự cột với màn hình, số theo VND.
function sheetExport(data) {
  const y = data.year;
  const done = data.lastMonth;
  const text = (header, width = 30) => ({ header, width });
  const money = (header) => ({ header, width: 18 });
  const columns = [
    text('No.', 6), text('Main item / Expenses', 40), text('L8 Code', 12), text('BAU/NEW', 10),
    money(`Payment Actual ${done}T-${y - 1}`), money(`Payment Forecast ${12 - done}T-${y - 1}`), money(`Payment Total ${y - 1}`),
    money(`Expense Actual ${done}T-${y - 1}`), money(`Expense Forecast ${12 - done}T-${y - 1}`), money(`Expense Total ${y - 1}`),
    text(`Cơ sở ước tính ${12 - done}T-${y - 1}`),
    money(`Budget ${y - 1} gốc`), money(`Budget ${y - 1} điều chỉnh`), money(`Budget ${y - 1} tổng`), money('% Budget'),
    money(`Thực chi ${y - 2}`), money(`Ước ${y - 1}`),
    money(`FAD Budget ${y}`), money(`Định hướng ${y + 1}`), money(`Định hướng ${y + 2}`), money(`Định hướng ${y + 3}`),
    text(`FAD yếu tố cấu thành chi phí ${y}`), text('FAD comments'),
    money(`Khối Budget ${y}`), text(`Khối yếu tố cấu thành chi phí ${y}`), text('Khối comment'),
  ];
  const figures = (l) => [l.calc.payment.toDate, l.calc.payment.forecast, l.calc.payment.total,
    l.calc.expense.toDate, l.calc.expense.forecast, l.calc.expense.total, null,
    l.calc.budget.original, l.calc.budget.adjustment, l.calc.budget.total, l.calc.budget.usedPct ?? '',
    l.calc.priorActual, l.calc.expense.total, l.amount, ...l.calc.outlook, null, null, l.sheet?.khoiAmount ?? 0];
  const live = data.lines.filter((l) => !l.excluded);
  const rank = (name) => { const at = (data.mainItems || []).indexOf(name); return at < 0 ? Infinity : at; };
  const items = [...new Set(live.map((l) => l.mainItem || l.group))].sort((a, b) => rank(a) - rank(b) || String(a).localeCompare(String(b), 'vi'));
  const rows = items.flatMap((item, i) => {
    const own = live.filter((l) => (l.mainItem || l.group) === item);
    const values = own.map(figures);
    const total = values[0].map((v, k) => (v === null ? '' : values.reduce((s, r) => s + (Number(r[k]) || 0), 0)));
    total[10] = total[9] > 0 ? Math.round((total[5] / total[9]) * 1000) / 10 : '';
    return [
      [i + 1, item, '', '', ...total, '', ''],
      ...own.map((l) => {
        const v = figures(l);
        v[6] = l.sheet?.basis || '';
        v[17] = l.note || '';
        v[18] = l.comment || '';
        return ['', l.name || '', l.costCode, l.expenseType, ...v, l.sheet?.khoiFactors || '', l.sheet?.khoiComment || ''];
      }),
    ];
  });
  return { columns, rows };
}

const number = z.number().min(0).max(1e15).nullish();
const saveSchema = z.object({
  costCenter: z.string().min(1).max(50),
  revision: z.number().int().min(0),
  settings: z.object({
    ratePct: z.number().min(-100).max(1000),
    groupRates: z.record(z.string().max(200), z.number().min(-100).max(1000)),
    months: z.number().int().min(1).max(3),
    spreadPct: z.number().min(0).max(10000),
    outlookRatePct: z.number().min(-100).max(1000).nullish(),
    required: z.array(z.enum(['basis', 'factors', 'khoiAmount', 'khoiFactors'])).optional(),
  }).optional(),
  lines: z.array(z.object({
    costCode: z.string().min(1).max(50),
    expenseType: z.enum(['BAU', 'NEW']),
    method: z.enum(['AVERAGE', 'NONE', 'MANUAL']).nullish(),
    months: z.number().int().min(1).max(3).nullish(),
    ratePct: z.number().min(-100).max(1000).nullish(),
    manualEstimate: number,
    override: number,
    note: z.string().max(2000).nullish(),
    comment: z.string().max(2000).nullish(),
    excluded: z.boolean().optional(),
    sheet: z.object({
      payForecast: number,
      basis: z.string().max(2000).nullish(),
      outlook: z.array(number).max(3).optional(),
      khoiAmount: number,
      khoiFactors: z.string().max(2000).nullish(),
      khoiComment: z.string().max(2000).nullish(),
      items: z.array(z.object({
        name: z.string().trim().min(1, 'Nhập tên khoản của dòng chi tiết.').max(500),
        quantity: number, price: number, amount: number,
        note: z.string().max(2000).nullish(),
      })).max(500).optional(),
    }).optional(),
  })).max(1000),
  reasons: z.array(z.object({
    costCode: z.string().max(50), expenseType: z.string().max(10).nullish(), item: z.string().max(100).nullish(), reason: z.string().max(1000),
  })).max(1000).optional(),
});

// deps: {flowOptions} của cycles.js, để khỏi require vòng.
function forecastRoutes(router, deps) {
  const idOf = (req) => ({ id: z.coerce.number().int().parse(req.params.id), division: z.string().min(1).max(50).parse(req.params.code) });
  const manage = requirePermission('budget_cycle.manage');

  const view = async (c, id, division, user) => {
    const cycle = await cycleOf(c, id);
    const header = await headerOf(c, cycle.year, division);
    const settings = settingsOf(cycle.settings);
    const { role, block, released, plan } = await access(c, cycle, division, user, deps);
    const stored = header ? await linesOf(c, cycle.year, division) : [];
    const lastMonth = header?.lastMonth ?? (await actualsOf(c, cycle.year - 1, division)).lastMonth;
    const codes = await activeCodes(c);
    const own = codes.allowed.get(division);
    const extra = await extrasOf(c, cycle.year - 1, division);
    const levels = await mainItemsOf(c);
    const itemOrder = (await c.query('SELECT name FROM public_main_items ORDER BY sort_order, name')).rows.map((x) => x.name);
    const addable = (await c.query('SELECT code, name, expense_type AS "expenseType", budget_level AS "mainItem" FROM public_cost_codes WHERE active ORDER BY code')).rows
      .filter((x) => !own || own.has(x.code));
    const ids = await entriesOf(c, 'budget_forecast', entityId(cycle.year, division), HISTORY, 50);
    const names = new Map((await c.query('SELECT id, full_name FROM public_users WHERE id = ANY($1)', [ids.map((e) => e.actorId)])).rows
      .map((u) => [u.id, u.full_name]));
    const stale = Boolean(header) && (header.actualBatch !== await latestBatch(c, cycle.year - 1)
      || JSON.stringify(settingsOf(header.settings)) !== JSON.stringify(settings));
    return {
      year: cycle.year, division, variancePct: cycle.variancePct, settings, header, lastMonth, stale,
      role: role || null, block: block || null, released: Boolean(released), planId: plan?.id || null,
      pending: Boolean(cycle.request?.divisions.includes(division)),
      revision: plan?.revision ?? 0,
      mainItems: itemOrder,
      lines: stored.map((l) => {
        const r = compute({ ...l, mainItem: levels.get(l.costCode) }, lastMonth, header.settings);
        // Tiền thanh toán và ngân sách năm trước gắn vào dòng đúng loại BAU/NEW của danh mục.
        const own = l.expenseType === (codes.expenseTypes.get(l.costCode) || 'BAU');
        const sheetValues = sheetOf(l, {
          lastMonth, settings, payments: (own && extra.payments.get(l.costCode)) || Array(12).fill(0),
          reference: own ? extra.references.get(l.costCode) : null, budget: extra.budgets.get(`${l.costCode}|${l.expenseType}`),
        });
        return {
          ...l, threads: threadsOf(l.sheet), changed: changedSince(l.sheet, l), was: wasOf(l.sheet, l), calc: sheetValues, missing: l.excluded || !(l.amount > 0) ? [] : missingFields(l, settings.required, lastMonth),
          group: groupOf(l.costCode), toDate: r.toDate, usedMethod: r.method, usedMonths: r.windowMonths, runRate: r.runRate,
          usedRate: r.ratePct, auto: r.auto, warnings: r.warnings, changePct: changePct(l.amount, l.estimate),
          needsNote: !l.excluded && needsNote(l.amount, l.estimate, cycle.variancePct),
        };
      }),
      codes: addable,
      costCenters: [...codes.costCenters].sort(),
      history: ids.map((e) => ({ action: e.action, actorName: names.get(e.actorId) || null, at: e.createdAt, detail: e.after })),
    };
  };

  const guard = async (c, id, division, user) => {
    const cycle = await cycleOf(c, id, true);
    const { block } = await access(c, cycle, division, user, deps);
    if (block) throw new HttpError(409, 'FORECAST_LOCKED', block);
    return cycle;
  };

  router.get('/:id/forecast/:code', manage, h(async (req, res) => {
    const { id, division } = idOf(req);
    res.json(await view(pool, id, division, req.user));
  }));

  router.post('/:id/forecast/:code/generate', manage, h(async (req, res) => {
    const { id, division } = idOf(req);
    await tx(async (c) => {
      const cycle = await guard(c, id, division, req.user);
      const { header, lines } = await generate(c, cycle, division, req.user.id);
      const old = new Map((await linesOf(c, cycle.year, division)).map((l) => [`${l.costCode}|${l.expenseType}`, l]));
      const saved = await save(c, cycle, division, header, lines, req.user.id);
      // Tính lại từ thực chi là số máy tính, chỉ ghi lại chứ không đòi lý do.
      await recordForecast(c, cycle, division, old, saved, req.user, { enforce: false });
      await audit(c, req.user.id, 'FORECAST_GENERATE', 'budget_forecast', entityId(cycle.year, division), null,
        { lastMonth: header.lastMonth, lineCount: saved.length, total: saved.reduce((s, l) => s + (l.excluded ? 0 : l.amount), 0) });
    });
    res.json(await view(pool, id, division, req.user));
  }));

  router.put('/:id/forecast/:code', manage, h(async (req, res) => {
    const { id, division } = idOf(req);
    const body = saveSchema.parse(req.body);
    await tx(async (c) => {
      let cycle = await guard(c, id, division, req.user);
      if (((await planOf(c, cycle.year, division))?.revision ?? 0) !== body.revision) {
        throw new HttpError(409, 'STALE_DATA', 'Người khác vừa lưu bảng này. Tải lại trang để lấy số mới rồi sửa lại.');
      }
      if (body.settings) {
        // Cách tính chung dùng cho mọi Phòng ban: đang có hồ sơ chờ duyệt thì chỉ người duyệt được đổi.
        const state = await access(c, cycle, division, req.user, deps);
        if (cycle.request && state.role !== 'approver') {
          throw new HttpError(409, 'SETTINGS_LOCKED', 'Đang có Phòng ban chờ duyệt phát hành, chưa đổi được cách tính chung của kỳ.');
        }
        await c.query('UPDATE budget_cycles SET forecast_settings = $2 WHERE id = $1', [id, JSON.stringify(body.settings)]);
        cycle = await cycleOf(c, id);
      }
      const codes = await activeCodes(c);
      if (!codes.costCenters.has(body.costCenter)) throw new HttpError(400, 'INVALID_CODE', `Cost Center ${body.costCenter} không có hoặc đã ngừng dùng.`);
      const header = await headerOf(c, cycle.year, division);
      const old = new Map((await linesOf(c, cycle.year, division)).map((l) => [`${l.costCode}|${l.expenseType}`, l]));
      const actuals = await actualsOf(c, cycle.year - 1, division);
      const own = codes.allowed.get(division);
      const seen = new Set();
      const changed = [];
      const lines = body.lines.map((l) => {
        const key = `${l.costCode}|${l.expenseType}`;
        if (seen.has(key)) throw new HttpError(409, 'DUPLICATE_LINE', `Mã ${l.costCode} (${l.expenseType}) bị trùng.`);
        seen.add(key);
        const before = old.get(key);
        if (!before && (!codes.costCodes.has(l.costCode) || (own && !own.has(l.costCode)))) {
          throw new HttpError(400, 'INVALID_CODE', `Mã chi phí ${l.costCode} không dùng được cho Phòng ban ${division}.`);
        }
        const sheet = mergeSheet(before?.sheet, l.sheet || before?.sheet);
        const override = overrideOf(sheet, l.override);
        const dirty = !before || inputs(before) !== inputs({ ...l, sheet, override });
        if (dirty) changed.push({ costCode: l.costCode, before: before ? before.amount : null, excluded: Boolean(l.excluded) });
        return {
          ...l,
          sheet,
          override,
          // Thực chi giữ theo lần tính gần nhất; chỉ "Tính lại" mới lấy số mới.
          actuals: before?.actuals || Array(12).fill(0),
          editedById: dirty ? req.user.id : before.editedById,
          editedAt: dirty ? new Date() : before.editedAt,
        };
      });
      // Dòng bị bỏ khỏi danh sách vẫn giữ dạng đã loại, để "Tính lại" không tự thêm vào.
      for (const [key, l] of old) {
        if (!seen.has(key)) { lines.push({ ...l, excluded: true, editedById: req.user.id, editedAt: new Date() }); changed.push({ costCode: l.costCode, excluded: true }); }
      }
      const saved = await save(c, cycle, division, {
        costCenter: body.costCenter,
        lastMonth: header?.lastMonth ?? actuals.lastMonth,
        actualBatch: header?.actualBatch ?? await latestBatch(c, cycle.year - 1),
      }, lines, req.user.id);
      await recordForecast(c, cycle, division, old, saved, req.user, { reasons: body.reasons });
      const amounts = new Map(saved.map((l) => [l.costCode, l.amount]));
      await audit(c, req.user.id, 'FORECAST_UPDATE', 'budget_forecast', entityId(cycle.year, division), null, {
        changed: changed.map((x) => ({ ...x, after: amounts.get(x.costCode) })),
        total: saved.reduce((s, l) => s + (l.excluded ? 0 : l.amount), 0),
      });
    });
    res.json(await view(pool, id, division, req.user));
  }));

  router.get('/:id/forecast/:code/xlsx', manage, h(async (req, res) => {
    const { id, division } = idOf(req);
    const data = await view(pool, id, division, req.user);
    const { columns, rows } = sheetExport(data);
    const buffer = writeXlsx(`${division} ${data.year}`, columns, rows);
    res.json({ name: `forecast-${division}-${data.year}.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentBase64: buffer.toString('base64') });
  }));

  const lineKey = { costCode: z.string().min(1).max(50), expenseType: z.enum(['BAU', 'NEW']) };
  // Sửa ô sheet của một dòng mà không tính lại: bình luận và cờ cần sửa.
  const onLine = async (req, body, change) => {
    const { id, division } = idOf(req);
    await tx(async (c) => {
      const cycle = await cycleOf(c, id, true);
      const line = (await linesOf(c, cycle.year, division)).find((l) => l.costCode === body.costCode && l.expenseType === body.expenseType);
      if (!line) throw new HttpError(404, 'NOT_FOUND', 'Lưu bảng trước rồi mới ghi được vào dòng này.');
      const state = await access(c, cycle, division, req.user, deps);
      await setSheet(c, cycle.year, division, line, await change(c, { cycle, division, line, state }));
    });
    return view(pool, id, division, req.user);
  };

  // Bình luận ghi tên người viết; đang chờ duyệt thì người trình vẫn trao đổi được, không sửa số.
  router.post('/:id/forecast/:code/comment', manage, h(async (req, res) => {
    const b = z.object({ ...lineKey, field: z.enum(['fad', 'khoi']), text: z.string().trim().min(1, 'Nhập nội dung.').max(2000) }).parse(req.body);
    res.json(await onLine(req, b, (c, { cycle, line, state }) => {
      if (state.released || cycle.status === 'CLOSED') throw new HttpError(409, 'FORECAST_LOCKED', state.block);
      return addComment(line.sheet, b.field, { id: randomUUID(), byId: req.user.id, by: req.user.fullName, at: new Date().toISOString(), text: b.text });
    }));
  }));

  router.delete('/:id/forecast/:code/comment', manage, h(async (req, res) => {
    const b = z.object({ ...lineKey, field: z.enum(['fad', 'khoi']), commentId: z.string().uuid() }).parse(req.body);
    res.json(await onLine(req, b, (c, { cycle, line, state }) => {
      if (state.released || cycle.status === 'CLOSED') throw new HttpError(409, 'FORECAST_LOCKED', state.block);
      const next = removeComment(line.sheet, b.field, b.commentId, req.user.id);
      if (!next) throw new HttpError(403, 'FORBIDDEN', 'Chỉ xóa được bình luận của mình.');
      return next;
    }));
  }));

  // Người duyệt đặt hoặc gỡ cờ cần sửa; người lập đánh dấu đã sửa.
  router.post('/:id/forecast/:code/fix', manage, h(async (req, res) => {
    const b = z.object({ ...lineKey, action: z.enum(['flag', 'clear', 'done']) }).parse(req.body);
    res.json(await onLine(req, b, (c, { line, state }) => {
      const wanted = b.action === 'done' ? 'preparer' : 'approver';
      if (state.role !== wanted) throw new HttpError(403, 'FORBIDDEN_ROLE', state.block || 'Bạn không làm được thao tác này ở bước hiện tại.');
      const sheet = { ...line.sheet };
      if (b.action === 'flag') sheet.fix = { by: req.user.fullName, done: false };
      else if (b.action === 'clear') delete sheet.fix;
      else if (sheet.fix) sheet.fix = { ...sheet.fix, done: true };
      return sheet;
    }));
  }));

  // Thiếu mã thì tạo ngay ở bảng: ghi vào danh mục, giao cho Phòng ban, báo người quản trị danh mục rà sau.
  router.post('/:id/forecast/:code/new-code', manage, h(async (req, res) => {
    const { id, division } = idOf(req);
    const b = z.object({
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_.-]{0,29}$/, 'Mã gồm chữ, số, chấm, gạch ngang, gạch dưới, tối đa 30 ký tự.'), name: z.string().trim().min(1, 'Nhập tên khoản chi.').max(500),
      expenseType: z.enum(['BAU', 'NEW']), budgetLevel: z.string().trim().min(1, 'Chọn Main Item.').max(200),
    }).parse(req.body);
    await tx(async (c) => {
      await guard(c, id, division, req.user);
      await createOwnedCode(c, req.user.id, b, division);
      const admins = (await usersWithPermission(c, 'catalog.manage')).map((u) => u.id);
      await mail(c, admins, {
        subject: `Mã chi phí mới cần rà soát: ${b.code}`,
        body: `${req.user.fullName} tạo mã ${b.code} - ${b.name} (${b.budgetLevel}) cho ${division} khi lập ngân sách.`,
        path: '/catalog',
      });
    });
    res.json(await view(pool, id, division, req.user));
  }));

  // Người duyệt trả lại (sửa rồi trình lại) hoặc từ chối (loại khỏi đợt này) riêng một Phòng ban. Bản nháp vẫn giữ.
  router.post('/:id/publish/decide', manage, h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = z.object({
      division: z.string().min(1).max(50),
      decision: z.enum(['RETURNED', 'REJECTED']),
      reason: z.string().trim().min(1, 'Nhập lý do.').max(1000),
    }).parse(req.body);
    await tx(async (c) => {
      const cycle = await cycleOf(c, id, true);
      if (!cycle.request?.divisions.includes(b.division)) throw new HttpError(409, 'NO_REQUEST', 'Phòng ban này không còn chờ duyệt.');
      const { role, block } = await access(c, cycle, b.division, req.user, deps);
      if (role !== 'approver') throw new HttpError(403, 'FORBIDDEN_ROLE', block || 'Chỉ người duyệt phát hành được trả lại hoặc từ chối.');
      const divisions = cycle.request.divisions.filter((d) => d !== b.division);
      await c.query('UPDATE budget_cycles SET publish_request = $2 WHERE id = $1',
        [id, divisions.length ? JSON.stringify({ ...cycle.request, divisions }) : null]);
      await c.query(
        'UPDATE budget_forecasts SET decision = $3, decision_reason = $4, decided_by = $5, decided_at = now() WHERE year = $1 AND division = $2',
        [cycle.year, b.division, b.decision, b.reason, req.user.id],
      );
      const label = b.decision === 'RETURNED' ? 'Trả lại' : 'Loại Phòng ban khỏi đợt';
      await audit(c, req.user.id, b.decision === 'RETURNED' ? 'FORECAST_RETURN' : 'FORECAST_REJECT', 'budget_forecast',
        entityId(cycle.year, b.division), null, { reason: b.reason });
      await deps.mail(c, [cycle.request.by], {
        subject: `${label} phát hành ngân sách ${b.division} năm ${cycle.year}`, body: `Lý do: ${b.reason}`, path: '/budget-cycles',
      });
    });
    res.json({ ok: true });
  }));
}

// Lưu mốc số lúc trình, để lần sau người duyệt thấy ô nào đã đổi.
async function markSubmission(c, year, divisions) {
  await c.query(
    'UPDATE budget_forecasts SET decision = NULL, decision_reason = NULL, decided_by = NULL, decided_at = NULL WHERE year = $1 AND division = ANY($2)',
    [year, divisions],
  );
  for (const division of divisions) {
    for (const l of await linesOf(c, year, division)) await setSheet(c, year, division, l, markSubmitted(l.sheet, l));
  }
}

module.exports = { assertReady, forecastRoutes, markSubmission, summaries };
