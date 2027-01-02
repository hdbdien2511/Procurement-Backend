const express = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { announce } = require('../platform/index');
const { authenticate, can, holdersOf, requirePermission, roleHolders, userProfile } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { getPlanOptions, listTemplates, namedIds, pickTemplate, planOptions } = require('../workflow/index');
const { checkActuals, closeError, deleteError, lockedError, parseDeadlines, releasesDirectly, roleGateError, RELEASE_TEMPLATE, releaseText } = require('./cycle-rules');

const { leadersOf, mail, withPermission } = require('./notify');
const { decisionError } = require('./cycle-rules');
const { worksheetOf } = require('./worksheet');
const { assertReady, forecastRoutes, markSubmission, summaries } = require('./forecast');

const cyclesRouter = express.Router();
cyclesRouter.use(authenticate);
const actualsRouter = express.Router();
actualsRouter.use(authenticate);

const SELECT = `SELECT c.id, c.year, c.status, c.deadlines, c.variance_pct::float8 AS "variancePct", c.created_at AS "createdAt", c.publish_request AS "publishRequest",
    (SELECT COALESCE(sum(a.amount),0)::float8 FROM budget_actuals a WHERE a.year = c.year - 1) AS "previousActual",
    (SELECT count(DISTINCT a.division)::int FROM budget_actuals a WHERE a.year = c.year - 1) AS "previousActualDivisions"
  FROM budget_cycles c`;

cyclesRouter.get('/', requirePermission('budget_plan.view', 'budget_cycle.manage'), h(async (_req, res) => {
  res.json((await pool.query(`${SELECT} ORDER BY c.year DESC`)).rows);
}));

const settings = {
  deadlines: z.record(z.string(), z.string()).default({}),
  variancePct: z.number().min(0).max(1000),
};

function deadlinesOf(input) {
  const { value, error } = parseDeadlines(input);
  if (error) throw new HttpError(400, 'BAD_DEADLINE', error);
  return value;
}

cyclesRouter.post('/', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const b = z.object({ year: z.number().int().min(2000).max(2100), ...settings }).parse(req.body);
  const deadlines = deadlinesOf(b.deadlines);
  const id = await tx(async (c) => {
    const r = await c.query(
      `INSERT INTO budget_cycles (year, deadlines, variance_pct, created_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (year) DO NOTHING RETURNING id`,
      [b.year, JSON.stringify(deadlines), b.variancePct, req.user.id],
    );
    if (!r.rowCount) throw new HttpError(409, 'DUPLICATE', `Năm ${b.year} đã có kỳ ngân sách.`);
    await audit(c, req.user.id, 'CYCLE_CREATE', 'budget_cycle', String(r.rows[0].id), null, { year: b.year, deadlines, variancePct: b.variancePct });
    return r.rows[0].id;
  });
  res.status(201).json({ id });
}));

cyclesRouter.put('/:id', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const b = z.object(settings).parse(req.body);
  const deadlines = deadlinesOf(b.deadlines);
  await tx(async (c) => {
    const old = (await c.query(
      'SELECT status, deadlines, variance_pct::float8 AS "variancePct" FROM budget_cycles WHERE id = $1 FOR UPDATE', [id],
    )).rows[0];
    if (!old) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
    const locked = lockedError(old.status, can(req.user, 'budget_locked.edit'));
    if (locked) throw new HttpError(409, locked.code, locked.message);
    await c.query('UPDATE budget_cycles SET deadlines = $2, variance_pct = $3 WHERE id = $1', [id, JSON.stringify(deadlines), b.variancePct]);
    await audit(c, req.user.id, 'CYCLE_UPDATE', 'budget_cycle', String(id), old, { status: old.status, deadlines, variancePct: b.variancePct });
  });
  res.json({ id });
}));

// FAD khóa kỳ khi không chờ thêm Phòng ban nào. Không mở lại được.
cyclesRouter.post('/:id/close', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const { reason } = z.object({ reason: z.string().trim().min(1, 'Cần nhập lý do khóa kỳ.').max(1000) }).parse(req.body);
  await tx(async (c) => {
    const cycle = await openCycle(c, id);
    const problem = closeError(cycle);
    if (problem) throw new HttpError(409, problem.code, problem.message);
    const unissued = (await c.query(
      `SELECT d.code FROM public_divisions d WHERE d.active AND d.budget_control
         AND NOT EXISTS (SELECT 1 FROM budget_plans p WHERE p.year = $1 AND p.division = d.code AND p.status = 'ACTIVE')
       ORDER BY d.code`, [cycle.year],
    )).rows.map((r) => r.code);
    await c.query("UPDATE budget_cycles SET status = 'CLOSED' WHERE id = $1", [id]);
    await audit(c, req.user.id, 'CYCLE_CLOSE', 'budget_cycle', String(id), { status: cycle.status }, { status: 'CLOSED', reason, unissued });
  });
  res.json({ ok: true });
}));

// Chỉ xóa được kỳ chưa phát hành cho Phòng ban nào. Bản nháp của FAD bị xóa theo; phiếu đã tạo ngoài kỳ, thực chi và tệp mẫu của năm giữ nguyên.
cyclesRouter.delete('/:id', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  await tx(async (c) => {
    const cycle = (await c.query('SELECT year, status, deadlines FROM budget_cycles WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
    const released = (await c.query(
      "SELECT count(*)::int AS n FROM budget_plans WHERE year = $1 AND from_cycle AND NOT fad_draft AND status <> 'CANCELLED'", [cycle.year],
    )).rows[0].n;
    const problem = deleteError(cycle.status, released);
    if (problem) throw new HttpError(409, problem.code, problem.message);
    const plans = (await c.query('SELECT id, division FROM budget_plans WHERE year = $1 AND fad_draft FOR UPDATE', [cycle.year])).rows;
    const ids = plans.map((p) => p.id);
    await c.query('DELETE FROM budget_attachments WHERE plan_id = ANY($1)', [ids]);
    await c.query('DELETE FROM budget_plans WHERE id = ANY($1)', [ids]);
    await c.query('DELETE FROM budget_forecasts WHERE year = $1', [cycle.year]);
    await c.query('DELETE FROM budget_cycles WHERE id = $1', [id]);
    await audit(c, req.user.id, 'CYCLE_DELETE', 'budget_cycle', String(id), { ...cycle, plans }, null);
  });
  res.json({ id });
}));

const codesSchema = z.array(z.string().min(1).max(50)).min(1).max(500);

async function openCycle(c, id) {
  const cycle = (await c.query('SELECT year, status, deadlines, publish_request AS request FROM budget_cycles WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
  if (cycle.status === 'CLOSED') throw new HttpError(409, 'BAD_STATE', 'Kỳ đã khóa.');
  return cycle;
}

// Cấu hình luồng ngân sách đang áp dụng cho từng Phòng ban.
async function flowOptions(c, divisions) {
  const templates = await listTemplates(c, 'budget_plan');
  const rows = (await c.query('SELECT code, group_name AS "groupName" FROM public_divisions WHERE code = ANY($1)', [divisions])).rows;
  return Object.fromEntries(rows.map((d) => [d.code, planOptions(pickTemplate(templates, { division: d.code, groupName: d.groupName })?.options)]));
}

async function assertFlowRole(c, divisions, user, key) {
  const problem = roleGateError(await flowOptions(c, divisions), user.roles, key, namedIds(user));
  if (problem) throw new HttpError(403, problem.code, problem.message);
}

// Phòng ban trong phạm vi, tình trạng phiếu và forecast của năm.
cyclesRouter.get('/:id/divisions', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const r = await pool.query(
    `SELECT d.code, d.name, d.group_name AS "groupName", p.id AS "planId", p.status, p.fad_draft AS "fadDraft",
            (SELECT count(*)::int FROM budget_lines l WHERE l.plan_id = p.id) AS "lineCount"
     FROM public_divisions d
     LEFT JOIN budget_plans p ON p.division = d.code AND p.status <> 'CANCELLED'
       AND p.year = (SELECT year FROM budget_cycles WHERE id = $1)
     WHERE d.active AND d.budget_control
     ORDER BY d.group_name NULLS LAST, d.code`,
    [id],
  );
  const options = await flowOptions(pool, r.rows.map((d) => d.code));
  const money = new Map((await pool.query(
    `SELECT d.code,
            (SELECT COALESCE(sum(l.amount),0)::float8 FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id
              WHERE p.division = d.code AND p.year = c.year AND p.status <> 'CANCELLED') AS total,
            (SELECT COALESCE(sum(a.amount),0)::float8 FROM budget_actuals a WHERE a.division = d.code AND a.year = c.year - 1) AS actual,
            (SELECT COALESCE(max(a.month),0)::int FROM budget_actuals a WHERE a.division = d.code AND a.year = c.year - 1 AND a.amount <> 0) AS months
     FROM budget_cycles c, public_divisions d WHERE c.id = $1`, [id],
  )).rows.map((x) => [x.code, x]));
  const forecasts = await summaries(pool, id);
  const list = [];
  for (const d of r.rows) {
    list.push({
      ...d,
      forecast: forecasts.get(d.code) || null,
      direct: Boolean(options[d.code]?.publishOff),
      total: money.get(d.code)?.total || 0,
      actual: money.get(d.code)?.actual || 0,
      actualMonths: money.get(d.code)?.months || 0,
      receivers: (await namesOf(pool, await receiversOf(pool, d.code, options[d.code]))).map((u) => u.name),
    });
  }
  res.json(list);
}));

// Số từng mã chi phí của một Phòng ban: thực chi năm trước cạnh số đang có trong phiếu.
cyclesRouter.get('/:id/divisions/:code', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const division = z.string().min(1).max(50).parse(req.params.code);
  const r = await pool.query(
    `WITH cycle AS (SELECT year FROM budget_cycles WHERE id = $1),
     planned AS (SELECT l.cost_code, sum(l.amount) AS amount FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id, cycle
       WHERE p.division = $2 AND p.year = cycle.year AND p.status <> 'CANCELLED' GROUP BY l.cost_code),
     spent AS (SELECT a.cost_code, sum(a.amount) AS amount FROM budget_actuals a, cycle
       WHERE a.division = $2 AND a.year = cycle.year - 1 GROUP BY a.cost_code)
     SELECT COALESCE(p.cost_code, s.cost_code) AS "costCode",
            (SELECT name FROM public_cost_codes WHERE code = COALESCE(p.cost_code, s.cost_code)) AS name,
            COALESCE(s.amount,0)::float8 AS actual, p.amount::float8 AS planned
     FROM planned p FULL JOIN spent s ON s.cost_code = p.cost_code ORDER BY 1`,
    [id, division],
  );
  res.json(r.rows);
}));

// Đích danh ai trình, ai duyệt, cho màn Kỳ ngân sách.
cyclesRouter.get('/:id/people', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const cycle = (await pool.query('SELECT year, publish_request AS request FROM budget_cycles WHERE id = $1', [id])).rows[0];
  if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
  const pending = cycle.request?.divisions || await pendingDivisions(pool, cycle.year, null);
  const options = await flowOptions(pool, pending);
  const approverIds = (await eligible(pool, options, 'publish')).filter((userId) => userId !== cycle.request?.by);
  res.json({
    preparers: await namesOf(pool, await eligible(pool, options, 'draft')),
    approvers: await namesOf(pool, approverIds),
  });
}));

// Ai sẽ nhận thư phát hành của từng Phòng ban và mẫu mặc định, cho màn cấu hình luồng.
cyclesRouter.get('/release-preview', requirePermission('workflow.configure'), h(async (_req, res) => {
  const divisions = (await pool.query(
    'SELECT code FROM public_divisions WHERE active AND budget_control ORDER BY code',
  )).rows.map((d) => d.code);
  const names = new Map((await pool.query('SELECT id, full_name FROM public_users')).rows.map((u) => [u.id, u.full_name.replace(/\s*\(.*\)$/, '')]));
  const recipients = [];
  for (const division of divisions) {
    const ids = new Set([...await leadersOf(pool, [division]), ...await roleHolders(pool, 'GROUP_DIRECTOR', division)]);
    const people = [];
    for (const id of ids) {
      const user = await userProfile(pool, id);
      if (user?.active) people.push({ name: names.get(id), hasEmail: Boolean(user.email) });
    }
    recipients.push({ division, people: people.sort((a, b) => String(a.name).localeCompare(String(b.name))) });
  }
  const cycle = (await pool.query(
    "SELECT year, deadlines FROM budget_cycles WHERE status <> 'CLOSED' ORDER BY year DESC LIMIT 1",
  )).rows[0];
  res.json({ recipients, template: RELEASE_TEMPLATE, cycle: cycle ? { year: cycle.year, due: cycle.deadlines.departmentSubmit || null } : null });
}));

forecastRoutes(cyclesRouter, { flowOptions, mail });

// Người có quyền quản lý kỳ ngân sách và đủ vai trò, đúng người mà luồng đặt cho một bước.
// step: 'draft' (tổng hợp, trình) hoặc 'publish' (phê duyệt phát hành).
async function eligible(c, options, step) {
  let ids = [...new Set([
    ...await withPermission(c, 'budget_cycle.manage'),
    ...(await holdersOf(c, 'budget_cycle.manage')).map((u) => u.id),
  ])];
  for (const role of new Set(Object.values(options).map((o) => o[`${step}Role`]).filter(Boolean))) {
    const holders = await roleHolders(c, role, null);
    ids = ids.filter((id) => holders.includes(id));
  }
  for (const chosen of Object.values(options).map((o) => o[`${step}UserId`]).filter(Boolean)) {
    ids = ids.filter((id) => [].concat(chosen).includes(id));
  }
  return ids;
}

// Họ tên bỏ phần ghi chú trong ngoặc.
const namesOf = async (c, ids) => (await c.query(
  'SELECT id, full_name FROM public_users WHERE id = ANY($1) ORDER BY full_name', [ids],
)).rows.map((u) => ({ id: u.id, name: u.full_name.replace(/\s*\(.*\)$/, '') }));

// Người nhận phiếu của một Phòng ban: theo luồng, mặc định là lãnh đạo Phòng ban và GĐĐH Khối.
const receiversOf = async (c, division, options) => {
  const picked = options?.notifyUserIds || [];
  return picked.length ? picked
    : [...new Set([...await leadersOf(c, [division]), ...await roleHolders(c, 'GROUP_DIRECTOR', division)])];
};

// Phòng ban còn phát hành được: chưa có phiếu hoặc phiếu còn là bản nháp của FAD.
const pendingDivisions = async (c, year, divisions) => (await c.query(
  `SELECT d.code FROM public_divisions d
   WHERE d.active AND d.budget_control AND ($2::text[] IS NULL OR d.code = ANY($2))
     AND NOT EXISTS (SELECT 1 FROM budget_plans p WHERE p.year = $1 AND p.division = d.code
                     AND p.status <> 'CANCELLED' AND NOT p.fad_draft)
   ORDER BY d.code`,
  [year, divisions],
)).rows.map((r) => r.code);

// Mở bản nháp forecast cho Phòng ban, gửi thư kèm tệp tổng hợp (trừ Phòng ban đã gỡ bước thư).
async function release(c, cycle, id, request, actorId) {
  const { divisions } = request;
  const plans = (await c.query(
    `UPDATE budget_plans SET fad_draft = false
     WHERE year = $1 AND fad_draft AND status <> 'CANCELLED' AND division = ANY($2)
     RETURNING id, division`,
    [cycle.year, divisions],
  )).rows;
  await c.query(
    "UPDATE budget_cycles SET publish_request = NULL, status = CASE WHEN status = 'DRAFT' AND $2 THEN 'OPEN' ELSE status END WHERE id = $1",
    [id, plans.length > 0],
  );
  await audit(c, actorId, 'CYCLE_PUBLISH', 'budget_cycle', String(id), request, { plans });
  if (!plans.length) return plans;
  const values = { year: cycle.year, due: cycle.deadlines.departmentSubmit };
  // Thông báo chung cho cả công ty lấy mẫu mặc định; thư lấy mẫu áp dụng cho từng Phòng ban.
  const company = await getPlanOptions(c, {});
  await announce(c, releaseText(company, 'noticeTitle', values), releaseText(company, 'noticeBody', values), actorId);
  const options = await flowOptions(c, divisions);
  for (const plan of plans.filter((p) => !options[p.division]?.notifyOff)) {
    const recipients = await receiversOf(c, plan.division, options[plan.division]);
    const file = await worksheetOf(c, { id: plan.id, year: cycle.year, division: plan.division });
    await mail(c, recipients, {
      subject: releaseText(options[plan.division], 'mailSubject', { ...values, division: plan.division }),
      body: releaseText(options[plan.division], 'mailBody', { ...values, division: plan.division }),
      path: `/plans/${plan.id}`,
      attachment: file,
    });
  }
  return plans;
}

// Người thứ nhất trình phát hành cho Phòng ban được chọn (bỏ trống là tất cả). Chưa phát hành gì.
cyclesRouter.post('/:id/publish', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const chosen = z.object({ divisions: codesSchema.optional() }).parse(req.body || {}).divisions || null;
  const result = await tx(async (c) => {
    const cycle = await openCycle(c, id);
    if (cycle.request) throw new HttpError(409, 'PENDING_PUBLISH', 'Đang có yêu cầu phát hành chờ duyệt. Duyệt, trả lại hoặc rút lại trước.');
    const divisions = await pendingDivisions(c, cycle.year, chosen);
    if (!divisions.length) throw new HttpError(409, 'NOTHING_TO_PUBLISH', 'Các Phòng ban đã chọn đều được phát hành rồi.');
    await assertFlowRole(c, divisions, req.user, 'draftRole');
    await assertReady(c, id, divisions);
    await markSubmission(c, cycle.year, divisions);
    const request = { divisions, by: req.user.id, byName: req.user.fullName, at: new Date().toISOString() };
    if (releasesDirectly(await flowOptions(c, divisions))) {
      return { created: (await release(c, cycle, id, request, req.user.id)).length };
    }
    // Người duyệt phải giữ đủ vai trò phê duyệt phát hành mà luồng của các Phòng ban đã chọn yêu cầu.
    const others = (await eligible(c, await flowOptions(c, divisions), 'publish')).filter((userId) => userId !== req.user.id);
    if (!others.length) throw new HttpError(409, 'NO_APPROVER', 'Chưa có người thứ hai đủ vai trò để duyệt phát hành. Gán thêm người vào vai trò đặt ở bước phê duyệt phát hành của luồng ngân sách.');
    await c.query('UPDATE budget_cycles SET publish_request = $2 WHERE id = $1', [id, JSON.stringify(request)]);
    await audit(c, req.user.id, 'CYCLE_PUBLISH_REQUEST', 'budget_cycle', String(id), null, request);
    await mail(c, others, {
      subject: `Chờ bạn duyệt phát hành ngân sách năm ${cycle.year}`,
      body: `${req.user.fullName} trình phát hành cho ${divisions.length} Phòng ban: ${divisions.join(', ')}.`,
      path: '/budget-cycles',
    });
    return { requested: divisions.length };
  });
  res.json(result);
}));

// Người thứ hai duyệt: mở bản nháp, gửi thư kèm tệp tổng hợp của từng Phòng ban.
cyclesRouter.post('/:id/publish/approve', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const chosen = z.object({ divisions: codesSchema.optional() }).parse(req.body || {}).divisions || null;
  const created = await tx(async (c) => {
    const cycle = await openCycle(c, id);
    const problem = decisionError(cycle.request, req.user.id, 'approve');
    if (problem) throw new HttpError(409, problem.code, problem.message);
    const divisions = chosen ? cycle.request.divisions.filter((d) => chosen.includes(d)) : cycle.request.divisions;
    if (!divisions.length) throw new HttpError(409, 'NO_REQUEST', 'Phòng ban này không còn chờ duyệt.');
    const rest = cycle.request.divisions.filter((d) => !divisions.includes(d));
    const own = (await c.query(
      'SELECT DISTINCT division FROM budget_number_changes WHERE year = $1 AND division = ANY($2) AND step = 1 AND actor_id = $3',
      [cycle.year, divisions, req.user.id],
    )).rows.map((r) => r.division);
    if (own.length) throw new HttpError(409, 'SAME_PERSON', `Bạn đã tham gia lập bảng của ${own.join(', ')}. Cần một người khác duyệt phát hành.`);
    await assertFlowRole(c, divisions, req.user, 'publishRole');
    await assertReady(c, id, divisions);
    const count = (await release(c, cycle, id, { ...cycle.request, divisions }, req.user.id)).length;
    if (rest.length) await c.query('UPDATE budget_cycles SET publish_request = $2 WHERE id = $1', [id, JSON.stringify({ ...cycle.request, divisions: rest })]);
    await mail(c, [cycle.request.by], {
      subject: `Đã duyệt phát hành ngân sách năm ${cycle.year}`,
      body: `${req.user.fullName} đã duyệt và phát hành cho: ${divisions.join(', ')}. Số đã phát hành gồm cả phần người duyệt chỉnh, xem lịch sử ở màn forecast.`,
      path: '/budget-cycles',
    });
    return count;
  });
  res.json({ created });
}));

// Người duyệt trả lại, hoặc người trình rút lại.
cyclesRouter.post('/:id/publish/reject', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const reason = z.object({ reason: z.string().trim().max(1000).optional() }).parse(req.body || {}).reason || '';
  await tx(async (c) => {
    const cycle = await openCycle(c, id);
    const problem = decisionError(cycle.request, req.user.id, 'reject', reason);
    if (problem) throw new HttpError(409, problem.code, problem.message);
    const { by } = cycle.request;
    if (by !== req.user.id) await assertFlowRole(c, cycle.request.divisions, req.user, 'publishRole');
    await c.query('UPDATE budget_cycles SET publish_request = NULL WHERE id = $1', [id]);
    await audit(c, req.user.id, by === req.user.id ? 'CYCLE_PUBLISH_WITHDRAW' : 'CYCLE_PUBLISH_RETURN', 'budget_cycle', String(id), cycle.request, { reason });
    if (by !== req.user.id) {
      await mail(c, [by], { subject: `Trả lại yêu cầu phát hành ngân sách năm ${cycle.year}`, body: `Lý do: ${reason}`, path: '/budget-cycles' });
    }
  });
  res.json({ ok: true });
}));

const year = z.coerce.number().int().min(2000).max(2100);

// Số thực chi đã nạp của một Phòng ban, theo mã và tháng.
actualsRouter.get('/lines', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const q = z.object({ year, division: z.string().min(1).max(50) }).parse(req.query);
  const r = await pool.query(
    `SELECT a.cost_code AS "costCode", a.month, a.amount::float8 AS amount,
            (SELECT name FROM public_cost_codes WHERE code = a.cost_code) AS name
     FROM budget_actuals a WHERE a.year = $1 AND a.division = $2 ORDER BY a.cost_code, a.month`,
    [q.year, q.division],
  );
  res.json(r.rows);
}));

actualsRouter.get('/', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const q = z.object({ year }).parse(req.query);
  const [summary, batches] = await Promise.all([
    pool.query(
      `SELECT division, count(DISTINCT month)::int AS months, sum(amount)::float8 AS total
       FROM budget_actuals WHERE year = $1 GROUP BY division ORDER BY division`,
      [q.year],
    ),
    pool.query(
      `SELECT b.id, b.file_name AS "fileName", b.row_count AS "rowCount", b.total::float8 AS total, b.imported_at AS "importedAt",
              (SELECT full_name FROM public_users WHERE id = b.imported_by) AS "importedBy"
       FROM budget_actual_batches b WHERE b.year = $1 ORDER BY b.id DESC LIMIT 20`,
      [q.year],
    ),
  ]);
  const [payments, references] = await Promise.all([
    pool.query('SELECT division, count(DISTINCT month)::int AS months, sum(amount)::float8 AS total FROM budget_payments WHERE year = $1 GROUP BY division ORDER BY division', [q.year]),
    pool.query(`SELECT division, count(*)::int AS lines, sum(original)::float8 AS original, sum(adjustment)::float8 AS adjustment,
                  sum(prior_actual)::float8 AS "priorActual" FROM budget_references WHERE year = $1 GROUP BY division ORDER BY division`, [q.year]),
  ]);
  res.json({ divisions: summary.rows, batches: batches.rows, payments: payments.rows, references: references.rows });
}));

const importSchema = z.object({
  year,
  // EXPENSE: chi phí ghi nhận, dùng để lập ngân sách. PAYMENT: tiền đã thanh toán.
  kind: z.enum(['EXPENSE', 'PAYMENT']).default('EXPENSE'),
  fileName: z.string().trim().max(200).optional(),
  dryRun: z.boolean().default(true),
  // Kiểu từng ô kiểm ở checkActuals để báo lỗi theo dòng.
  rows: z.array(z.object({
    row: z.number().int().optional(),
    month: z.number().nullable(),
    division: z.string().max(50),
    costCode: z.string().max(50),
    amount: z.number().nullable(),
  })).min(1).max(20000),
});

actualsRouter.post('/import', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const b = importSchema.parse(req.body);
  const result = await tx(async (c) => {
    // Mã đã ngừng dùng vẫn nhận: thực chi năm trước có thể thuộc mã cũ.
    const codes = async (view) => new Set((await c.query(`SELECT code FROM ${view}`)).rows.map((r) => r.code));
    const known = { divisions: await codes('public_divisions'), costCodes: await codes('public_cost_codes') };
    const { errors, lines, total } = checkActuals(b.rows.map((r) => ({ ...r, amount: r.amount ?? NaN })), known);
    const summary = { errors: errors.slice(0, 500), errorCount: errors.length, lineCount: lines.length, total, replaced: 0, imported: false };
    if (errors.length) return summary;

    // Nạp lại một (tháng, Phòng ban) thì thay toàn bộ số cũ của tháng, Phòng ban đó.
    const pairs = [...new Set(lines.map((l) => `${l.month}|${l.division}`))];
    const match = `year = $1 AND month || '|' || division = ANY($2)`;
    const table = b.kind === 'PAYMENT' ? 'budget_payments' : 'budget_actuals';
    summary.replaced = (await c.query(b.kind === 'PAYMENT'
      ? `SELECT count(*)::int AS n FROM budget_payments WHERE ${match}`
      : `SELECT count(*)::int AS n FROM budget_actuals WHERE ${match}`, [b.year, pairs])).rows[0].n;
    if (b.dryRun) return summary;

    if (table === 'budget_payments') {
      await c.query(`DELETE FROM budget_payments WHERE ${match}`, [b.year, pairs]);
      await c.query(
        `INSERT INTO budget_payments (year, month, division, cost_code, amount)
         SELECT $1, x.month, x.division, x."costCode", x.amount
         FROM jsonb_to_recordset($2::jsonb) AS x(month int, division text, "costCode" text, amount numeric)`,
        [b.year, JSON.stringify(lines)],
      );
      await audit(c, req.user.id, 'PAYMENTS_IMPORT', 'budget_payment', String(b.year), null,
        { year: b.year, fileName: b.fileName || null, lineCount: lines.length, total, replaced: summary.replaced });
      return { ...summary, imported: true };
    }

    await c.query(`DELETE FROM budget_actuals WHERE ${match}`, [b.year, pairs]);
    const batch = (await c.query(
      'INSERT INTO budget_actual_batches (year, file_name, row_count, total, imported_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [b.year, b.fileName || null, lines.length, total, req.user.id],
    )).rows[0].id;
    await c.query(
      `INSERT INTO budget_actuals (batch_id, year, month, division, cost_code, amount)
       SELECT $1, $2, x.month, x.division, x."costCode", x.amount
       FROM jsonb_to_recordset($3::jsonb) AS x(month int, division text, "costCode" text, amount numeric)`,
      [batch, b.year, JSON.stringify(lines)],
    );
    await audit(c, req.user.id, 'ACTUALS_IMPORT', 'budget_actual_batch', String(batch), null,
      { year: b.year, fileName: b.fileName || null, lineCount: lines.length, total, replaced: summary.replaced });
    return { ...summary, imported: true };
  });
  res.json(result);
}));

const amount = z.number().min(-1e15).max(1e15);
const referenceSchema = z.object({
  year,
  fileName: z.string().trim().max(200).optional(),
  dryRun: z.boolean().default(true),
  rows: z.array(z.object({
    row: z.number().int().optional(),
    division: z.string().max(50),
    costCode: z.string().max(50),
    original: amount.nullable(),
    adjustment: amount.nullable(),
    priorActual: amount.nullable(),
  })).min(1).max(20000),
});

// Ngân sách gốc, điều chỉnh của năm và thực chi năm trước đó. Nạp lại thì thay toàn bộ số của Phòng ban có trong tệp.
actualsRouter.post('/reference', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const b = referenceSchema.parse(req.body);
  const result = await tx(async (c) => {
    const codes = async (view) => new Set((await c.query(`SELECT code FROM ${view}`)).rows.map((r) => r.code));
    const divisions = await codes('public_divisions');
    const costCodes = await codes('public_cost_codes');
    const errors = b.rows.flatMap((r) => {
      const problems = [
        !divisions.has(r.division) && `Phòng ban "${r.division}" không có trong danh mục`,
        !costCodes.has(r.costCode) && `Mã chi phí "${r.costCode}" không có trong danh mục`,
        [r.original, r.adjustment, r.priorActual].includes(null) && 'Số tiền không đọc được',
      ].filter(Boolean);
      return problems.map((message) => ({ row: r.row, message }));
    });
    const total = b.rows.reduce((s, r) => s + (r.original || 0) + (r.adjustment || 0), 0);
    const summary = { errors: errors.slice(0, 500), errorCount: errors.length, lineCount: b.rows.length, total, replaced: 0, imported: false };
    if (errors.length) return summary;
    const own = [...new Set(b.rows.map((r) => r.division))];
    summary.replaced = (await c.query('SELECT count(*)::int AS n FROM budget_references WHERE year = $1 AND division = ANY($2)', [b.year, own])).rows[0].n;
    if (b.dryRun) return summary;
    await c.query('DELETE FROM budget_references WHERE year = $1 AND division = ANY($2)', [b.year, own]);
    await c.query(
      `INSERT INTO budget_references (year, division, cost_code, original, adjustment, prior_actual)
       SELECT $1, x.division, x."costCode", sum(x.original), sum(x.adjustment), sum(x."priorActual")
       FROM jsonb_to_recordset($2::jsonb) AS x(division text, "costCode" text, original numeric, adjustment numeric, "priorActual" numeric)
       GROUP BY x.division, x."costCode"`,
      [b.year, JSON.stringify(b.rows)],
    );
    await audit(c, req.user.id, 'BUDGET_REFERENCE_IMPORT', 'budget_reference', String(b.year), null,
      { year: b.year, fileName: b.fileName || null, lineCount: b.rows.length, total, replaced: summary.replaced });
    return { ...summary, imported: true };
  });
  res.json(result);
}));

module.exports = { cyclesRouter, actualsRouter };
