const express = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { announce } = require('../platform/index');
const { authenticate, requirePermission, roleHolders } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { checkActuals, parseDeadlines } = require('./cycle-rules');

const { leadersOf, mail } = require('./notify');

const cyclesRouter = express.Router();
cyclesRouter.use(authenticate);
const actualsRouter = express.Router();
actualsRouter.use(authenticate);

const SELECT = `SELECT c.id, c.year, c.status, c.deadlines, c.variance_pct::float8 AS "variancePct", c.created_at AS "createdAt",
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
    if (old.status === 'CLOSED') throw new HttpError(409, 'BAD_STATE', 'Kỳ đã khóa, không sửa được.');
    await c.query('UPDATE budget_cycles SET deadlines = $2, variance_pct = $3 WHERE id = $1', [id, JSON.stringify(deadlines), b.variancePct]);
    await audit(c, req.user.id, 'CYCLE_UPDATE', 'budget_cycle', String(id), old, { status: old.status, deadlines, variancePct: b.variancePct });
  });
  res.json({ id });
}));

// Chỉ xóa được kỳ chưa phát hành. Bản nháp của FAD bị xóa theo; phiếu đã tạo ngoài kỳ, thực chi và tệp mẫu của năm giữ nguyên.
cyclesRouter.delete('/:id', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  await tx(async (c) => {
    const cycle = (await c.query('SELECT year, status, deadlines FROM budget_cycles WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
    if (cycle.status !== 'DRAFT') throw new HttpError(409, 'BAD_STATE', 'Kỳ đã phát hành, không xóa được.');
    const plans = (await c.query('SELECT id, division FROM budget_plans WHERE year = $1 AND fad_draft FOR UPDATE', [cycle.year])).rows;
    const ids = plans.map((p) => p.id);
    await c.query('DELETE FROM budget_attachments WHERE plan_id = ANY($1)', [ids]);
    await c.query('DELETE FROM budget_plans WHERE id = ANY($1)', [ids]);
    await c.query('DELETE FROM budget_cycles WHERE id = $1', [id]);
    await audit(c, req.user.id, 'CYCLE_DELETE', 'budget_cycle', String(id), { ...cycle, plans }, null);
  });
  res.json({ id });
}));

const codesSchema = z.array(z.string().min(1).max(50)).min(1).max(500);

async function openCycle(c, id) {
  const cycle = (await c.query('SELECT year, status, deadlines FROM budget_cycles WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy kỳ ngân sách.');
  if (cycle.status === 'CLOSED') throw new HttpError(409, 'BAD_STATE', 'Kỳ đã khóa.');
  return cycle;
}

// Tạo phiếu còn thiếu. divisions: null là mọi Phòng ban trong phạm vi.
const createPlans = async (c, cycle, userId, divisions, draft) => (await c.query(
  `INSERT INTO budget_plans (year, division, note, created_by, from_cycle, fad_draft)
   SELECT $1, d.code, $3, $2, true, $5 FROM public_divisions d
   WHERE d.active AND d.budget_control AND ($4::text[] IS NULL OR d.code = ANY($4))
     AND NOT EXISTS (SELECT 1 FROM budget_plans p WHERE p.year = $1 AND p.division = d.code AND p.status <> 'CANCELLED')
   RETURNING id, division`,
  [cycle.year, userId, `Phát hành kỳ ${cycle.year}`, divisions, draft],
)).rows;

// Phòng ban trong phạm vi và tình trạng phiếu của năm, để chọn khi tạo bản nháp hoặc phát hành.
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
  res.json(r.rows);
}));

// FAD tạo bản nháp để chuẩn bị số trước khi phát hành. Phòng ban chưa thấy, kỳ chưa đổi trạng thái.
cyclesRouter.post('/:id/draft', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const { divisions } = z.object({ divisions: codesSchema }).parse(req.body);
  const created = await tx(async (c) => {
    const cycle = await openCycle(c, id);
    const plans = await createPlans(c, cycle, req.user.id, divisions, true);
    await audit(c, req.user.id, 'CYCLE_DRAFT', 'budget_cycle', String(id), null, { plans });
    return plans.length;
  });
  res.json({ created });
}));

// Phát hành cho Phòng ban được chọn (bỏ trống là tất cả): tạo phiếu còn thiếu và mở bản nháp của FAD.
cyclesRouter.post('/:id/publish', requirePermission('budget_cycle.manage'), h(async (req, res) => {
  const id = z.coerce.number().int().parse(req.params.id);
  const divisions = z.object({ divisions: codesSchema.optional() }).parse(req.body || {}).divisions || null;
  const created = await tx(async (c) => {
    const cycle = await openCycle(c, id);
    const released = (await c.query(
      `UPDATE budget_plans SET fad_draft = false
       WHERE year = $1 AND fad_draft AND status <> 'CANCELLED' AND ($2::text[] IS NULL OR division = ANY($2))
       RETURNING id, division`,
      [cycle.year, divisions],
    )).rows;
    const plans = [...released, ...await createPlans(c, cycle, req.user.id, divisions, false)];
    if (!plans.length) return 0;
    if (cycle.status === 'DRAFT') await c.query("UPDATE budget_cycles SET status = 'OPEN' WHERE id = $1", [id]);
    await audit(c, req.user.id, 'CYCLE_PUBLISH', 'budget_cycle', String(id), { status: cycle.status }, { status: 'OPEN', plans });
    const due = cycle.deadlines.departmentSubmit;
    await announce(c, `Phát hành ngân sách năm ${cycle.year}`,
      `Phòng ban bắt đầu lập dự toán${due ? `, hạn nộp ${due.split('-').reverse().join('/')}` : ''}.`, req.user.id);
    for (const plan of plans) {
      const directors = await roleHolders(c, 'GROUP_DIRECTOR', plan.division);
      await mail(c, [...new Set([...await leadersOf(c, [plan.division]), ...directors])], {
        subject: `Phát hành ngân sách năm ${cycle.year}: ${plan.division}`,
        body: `Phân công và lập dự toán${due ? `, hạn nộp ${due.split('-').reverse().join('/')}` : ''}.`,
        path: `/plans/${plan.id}`,
      });
    }
    return plans.length;
  });
  res.json({ created });
}));

const year = z.coerce.number().int().min(2000).max(2100);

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
  res.json({ divisions: summary.rows, batches: batches.rows });
}));

const importSchema = z.object({
  year,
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
    summary.replaced = (await c.query(`SELECT count(*)::int AS n FROM budget_actuals WHERE ${match}`, [b.year, pairs])).rows[0].n;
    if (b.dryRun) return summary;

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

module.exports = { cyclesRouter, actualsRouter };
