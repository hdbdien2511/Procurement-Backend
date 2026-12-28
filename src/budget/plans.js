const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit');
const { activeRates, priceLine } = require('../currency');
const { assertViewDivision, assertWriteDivision, authenticate, requirePermission, viewDivisions } = require('../auth/middleware');
const { pool, tx } = require('../db');
const { h, HttpError } = require('../http');
const { MESSAGES, advance, blockReason } = require('../workflow/engine');
const { assertCanDecide, startFlow } = require('../workflow/store');
const { EXPENSE_TYPES, activeCodes, assertLines, codeErrors, lineKey } = require('./validate');

const plansRouter = Router();
plansRouter.use(authenticate);

const EDIT_ACTIONS = ['PLAN_CREATE', 'PLAN_CLONE', 'PLAN_IMPORT', 'PLAN_UPDATE', 'PLAN_SUBMIT'];

const lineSchema = z.object({
  costCode: z.string().min(1),
  costCenter: z.string().min(1),
  projectCode: z.string().min(1).nullish(),
  amount: z.number().positive().max(1e15),
  currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
  expenseType: z.enum(EXPENSE_TYPES).nullish(),
});

const planSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  division: z.string().min(1),
  note: z.string().max(1000).nullish(),
  lines: z.array(lineSchema).min(1),
});

// lines.amount là nguyên tệ; cột amount luôn lưu VND theo tỷ giá hiện hành.
async function insertLines(c, planId, lines) {
  const rates = await activeRates(c);
  for (const [i, line] of lines.entries()) {
    const l = priceLine(rates, line);
    if (!l) throw new HttpError(400, 'INVALID_CURRENCY', `Dòng ${i + 1}: loại tiền ${line.currency} không có hoặc đã ngừng dùng.`);
    await c.query(
      `INSERT INTO budget_lines (plan_id, cost_code, cost_center, project_code, amount, currency, fx_rate, original_amount, expense_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, COALESCE($9::text, (SELECT expense_type FROM cost_codes WHERE code = $2)))`,
      [planId, l.costCode, l.costCenter, l.projectCode || null, l.amount, l.currency, l.fxRate, l.originalAmount, l.expenseType || null],
    );
  }
}

async function loadPlan(c, id, forUpdate = false) {
  const r = await c.query(`SELECT * FROM budget_plans WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy phiếu dự toán.');
  return r.rows[0];
}

async function loadLines(c, planId) {
  const r = await c.query(
    `SELECT id, cost_code AS "costCode", cost_center AS "costCenter", project_code AS "projectCode",
            amount::float8 AS amount, currency, fx_rate::float8 AS "fxRate", original_amount::float8 AS "originalAmount",
            expense_type AS "expenseType"
     FROM budget_lines WHERE plan_id = $1 ORDER BY id`,
    [planId],
  );
  return r.rows;
}

async function editorIds(c, planId) {
  const r = await c.query(
    "SELECT DISTINCT actor_id FROM audit_log WHERE entity = 'budget_plan' AND entity_id = $1 AND action = ANY($2)",
    [String(planId), EDIT_ACTIONS],
  );
  return r.rows.map((x) => x.actor_id);
}

async function assertNoPlan(c, year, division) {
  const r = await c.query('SELECT id FROM budget_plans WHERE year = $1 AND division = $2 AND status <> \'CANCELLED\'', [year, division]);
  if (r.rows[0]) {
    throw new HttpError(409, 'DUPLICATE', `Phòng ban ${division} đã có phiếu năm ${year} (phiếu #${r.rows[0].id}).`);
  }
}

function planDto(p) {
  return {
    id: p.id,
    year: p.year,
    division: p.division,
    status: p.status,
    flow: p.flow || [],
    stepIndex: p.step_index,
    note: p.note,
    createdBy: p.created_by,
    createdAt: p.created_at,
    submittedAt: p.submitted_at,
    approvedAt: p.approved_at,
  };
}

plansRouter.get(
  '/',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const user = req.user;
    const q = z
      .object({
        year: z.coerce.number().int().optional(),
        division: z.string().optional(),
        status: z.string().optional(),
      })
      .parse(req.query);
    const params = [];
    const where = [];
    if (q.year) { params.push(q.year); where.push(`p.year = $${params.length}`); }
    if (q.division) { params.push(q.division); where.push(`p.division = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`p.status = $${params.length}`); }
    const scope = viewDivisions(user);
    if (scope) {
      params.push(scope);
      where.push(`p.division = ANY($${params.length})`);
    }
    const r = await pool.query(
      `SELECT p.*, COALESCE((SELECT SUM(amount) FROM budget_lines WHERE plan_id = p.id), 0)::float8 AS total
       FROM budget_plans p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.year DESC, p.division`,
      params,
    );
    const items = [];
    for (const p of r.rows) {
      const canDecide = p.status === 'PENDING' && !blockReason(p.flow, p.step_index, user, {
        creatorIds: [p.created_by, ...(await editorIds(pool, p.id))], division: p.division, type: 'budget_plan',
      });
      items.push({ ...planDto(p), total: p.total, canDecide });
    }
    res.json(items);
  }),
);

plansRouter.post(
  '/',
  requirePermission('budget_plan.edit'),
  h(async (req, res) => {
    const user = req.user;
    const body = planSchema.parse(req.body);
    assertWriteDivision(user, body.division);
    const id = await tx(async (c) => {
      await assertLines(c, body.division, body.lines);
      await assertNoPlan(c, body.year, body.division);
      const r = await c.query(
        'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.year, body.division, body.note || null, user.id],
      );
      const planId = r.rows[0].id;
      await insertLines(c, planId, body.lines);
      await audit(c, user.id, 'PLAN_CREATE', 'budget_plan', planId, null, body);
      return planId;
    });
    res.status(201).json({ id });
  }),
);

plansRouter.post(
  '/clone',
  requirePermission('budget_plan.edit'),
  h(async (req, res) => {
    const user = req.user;
    const body = z.object({ fromPlanId: z.number().int(), year: z.number().int().min(2000).max(2100) }).parse(req.body);
    const id = await tx(async (c) => {
      const src = await loadPlan(c, body.fromPlanId);
      assertWriteDivision(user, src.division);
      const lines = await loadLines(c, src.id);
      await assertLines(c, src.division, lines);
      await assertNoPlan(c, body.year, src.division);
      const r = await c.query(
        'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.year, src.division, `Kế thừa từ phiếu #${src.id} (${src.year})`, user.id],
      );
      const planId = r.rows[0].id;
      await insertLines(c, planId, lines.map((l) => ({ ...l, amount: l.originalAmount })));
      await audit(c, user.id, 'PLAN_CLONE', 'budget_plan', planId, null, { fromPlanId: src.id, year: body.year });
      return planId;
    });
    res.status(201).json({ id });
  }),
);

plansRouter.get(
  '/:id',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const plan = await loadPlan(pool, id);
    assertViewDivision(user, plan.division);
    const lines = await loadLines(pool, id);
    const ap = await pool.query(
      `SELECT a.id, a.step, a.kind, a.decision, a.comment, a.created_at AS "createdAt",
              u.full_name || COALESCE(' (thay ' || b.full_name || ')', '') AS "actorName"
       FROM approvals a JOIN users u ON u.id = a.actor_id LEFT JOIN users b ON b.id = a.on_behalf_of
       WHERE a.entity_type = 'budget_plan' AND a.entity_id = $1 ORDER BY a.id`,
      [id],
    );
    const editors = await editorIds(pool, id);
    const code = plan.status === 'PENDING'
      ? blockReason(plan.flow, plan.step_index, user, {
        creatorIds: [plan.created_by, ...editors], division: plan.division, type: 'budget_plan',
      })
      : 'BAD_STATE';
    res.json({
      ...planDto(plan), lines, approvals: ap.rows, editorIds: editors,
      canDecide: !code, blockedMessage: plan.status === 'PENDING' && code ? MESSAGES[code] : null,
    });
  }),
);

plansRouter.put(
  '/:id',
  requirePermission('budget_plan.edit'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const body = planSchema.omit({ year: true, division: true }).parse(req.body);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertWriteDivision(user, plan.division);
      if (!['DRAFT', 'RETURNED'].includes(plan.status)) {
        throw new HttpError(409, 'LOCKED', 'Phiếu đã gửi duyệt hoặc đang hiệu lực, không thể sửa.');
      }
      const before = await loadLines(c, id);
      await assertLines(c, plan.division, body.lines);
      await c.query('DELETE FROM budget_lines WHERE plan_id = $1', [id]);
      await insertLines(c, id, body.lines);
      await c.query('UPDATE budget_plans SET note = $2 WHERE id = $1', [id, body.note || null]);
      await audit(c, user.id, 'PLAN_UPDATE', 'budget_plan', id, { lines: before }, body);
    });
    res.json({ ok: true });
  }),
);

plansRouter.delete(
  '/:id',
  requirePermission('budget_plan.edit'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertWriteDivision(user, plan.division);
      if (!['DRAFT', 'RETURNED'].includes(plan.status)) {
        throw new HttpError(409, 'LOCKED', 'Chỉ xóa được phiếu nháp hoặc bị trả lại.');
      }
      await c.query('DELETE FROM budget_plans WHERE id = $1', [id]);
      await audit(c, user.id, 'PLAN_DELETE', 'budget_plan', id, planDto(plan), null);
    });
    res.json({ ok: true });
  }),
);

plansRouter.post(
  '/:id/submit',
  requirePermission('budget_plan.edit'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertWriteDivision(user, plan.division);
      if (!['DRAFT', 'RETURNED'].includes(plan.status)) {
        throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái có thể gửi duyệt.');
      }
      const lines = await loadLines(c, id);
      if (!lines.length) throw new HttpError(400, 'NO_LINES', 'Phiếu chưa có dòng dự toán.');
      await assertLines(c, plan.division, lines);
      const flow = await startFlow(c, 'budget_plan', lines.reduce((sum, l) => sum + l.amount, 0));
      await c.query(
        "UPDATE budget_plans SET status = 'PENDING', flow = $2, step_index = 0, submitted_at = now() WHERE id = $1",
        [id, JSON.stringify(flow)],
      );
      await audit(c, user.id, 'PLAN_SUBMIT', 'budget_plan', id, { status: plan.status }, { status: 'PENDING', flow });
    });
    res.json({ ok: true });
  }),
);

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'RETURN']),
  comment: z.string().max(1000).nullish(),
});

plansRouter.post(
  '/:id/decision',
  requirePermission('budget_plan.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const body = decisionSchema.parse(req.body);
    if (body.decision === 'RETURN' && !(body.comment && body.comment.trim())) {
      throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi trả lại.');
    }
    const status = await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      if (plan.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ duyệt.');
      const creatorIds = [plan.created_by, ...(await editorIds(c, id))];
      const amount = body.decision === 'APPROVE' ? (await loadLines(c, id)).reduce((sum, l) => sum + l.amount, 0) : undefined;
      const onBehalfOf = assertCanDecide(plan.flow, plan.step_index, user, {
        creatorIds, division: plan.division, type: 'budget_plan', amount,
      });
      const step = plan.flow[plan.step_index].role;
      const moved = advance(plan.flow, plan.step_index, user.id, onBehalfOf);
      let next = 'RETURNED';
      if (body.decision === 'APPROVE') next = moved.done ? 'ACTIVE' : 'PENDING';

      await c.query(
        'INSERT INTO approvals (entity_type, entity_id, step, actor_id, decision, comment, on_behalf_of, kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        ['budget_plan', id, step, user.id, body.decision, body.comment || null, onBehalfOf, plan.flow[plan.step_index].kind || null],
      );

      if (next === 'ACTIVE') {
        await c.query("UPDATE budget_plans SET status = 'ACTIVE', approved_at = now() WHERE id = $1", [id]);
        await c.query(
          `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
           SELECT id, 'APPROVE', amount, 'budget_plan', $3::text, 'Duyệt dự toán', $2::int FROM budget_lines WHERE plan_id = $1::int`,
          [id, user.id, String(id)],
        );
      } else if (next === 'PENDING') {
        await c.query('UPDATE budget_plans SET flow = $2, step_index = $3 WHERE id = $1', [
          id, JSON.stringify(moved.flow), moved.stepIndex,
        ]);
      } else {
        await c.query('UPDATE budget_plans SET status = $2 WHERE id = $1', [id, next]);
      }
      await audit(c, user.id, `PLAN_${body.decision}`, 'budget_plan', id, { status: plan.status }, { status: next, step, onBehalfOf });
      return next;
    });
    res.json({ status });
  }),
);

const importSchema = z.object({
  dryRun: z.boolean(),
  rows: z
    .array(
      z.object({
        year: z.number().int().min(2000).max(2100),
        division: z.string().min(1),
        costCode: z.string().min(1),
        costCenter: z.string().min(1),
        projectCode: z.string().min(1).nullish(),
        amount: z.number().positive().max(1e15),
        currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
        expenseType: z.enum(EXPENSE_TYPES).nullish(),
      }),
    )
    .min(1)
    .max(2000),
});

// Một file có thể gồm nhiều Phòng ban/năm: mỗi cặp thành một phiếu nháp, vẫn đi đủ luồng duyệt.
plansRouter.post(
  '/import',
  requirePermission('budget_plan.import'),
  h(async (req, res) => {
    const user = req.user;
    const body = importSchema.parse(req.body);
    const result = await tx(async (c) => {
      const codes = await activeCodes(c);
      const rates = await activeRates(c);
      const errors = [];
      const groups = new Map();
      const seen = new Map();
      body.rows.forEach((row, i) => {
        const messages = codeErrors(codes, row.division, row);
        const priced = priceLine(rates, row);
        if (!priced) messages.push(`Loại tiền ${row.currency} không có hoặc đã ngừng dùng`);
        const key = `${row.year}|${row.division}|${lineKey(codes, row)}`;
        if (seen.has(key)) messages.push(`Trùng với dòng ${seen.get(key)}`);
        seen.set(key, i + 1);
        if (messages.length) errors.push({ row: i + 1, message: messages.join('; ') });
        const group = `${row.year}|${row.division}`;
        if (!groups.has(group)) groups.set(group, { year: row.year, division: row.division, lines: [], total: 0 });
        groups.get(group).lines.push(row);
        groups.get(group).total += priced ? priced.amount : 0;
      });
      for (const g of groups.values()) {
        const r = await c.query('SELECT id FROM budget_plans WHERE year = $1 AND division = $2 AND status <> \'CANCELLED\'', [g.year, g.division]);
        if (r.rows[0]) {
          errors.push({ row: null, message: `Phòng ban ${g.division} đã có phiếu năm ${g.year} (phiếu #${r.rows[0].id})` });
        }
      }
      const plans = [...groups.values()].map((g) => ({
        year: g.year, division: g.division, lineCount: g.lines.length, total: g.total,
      }));
      if (errors.length || body.dryRun) return { errors, plans, created: false };

      for (const [i, g] of [...groups.values()].entries()) {
        const r = await c.query(
          'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
          [g.year, g.division, 'Nạp từ file', user.id],
        );
        plans[i].id = r.rows[0].id;
        await insertLines(c, plans[i].id, g.lines);
        await audit(c, user.id, 'PLAN_IMPORT', 'budget_plan', plans[i].id, null, { lines: g.lines });
      }
      return { errors, plans, created: true };
    });
    res.json(result);
  }),
);

module.exports = { plansRouter };
