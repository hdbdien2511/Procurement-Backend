const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertWriteDivision, authenticate, requirePermission, viewDivisions } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { E6_MESSAGE, h, HttpError } = require('../../shared/http');

const ledgerRouter = Router();
ledgerRouter.use(authenticate);

const REMAINING_SQL = `
  COALESCE(SUM(CASE WHEN type IN ('APPROVE','ADJUST_IN','RELEASE') THEN amount
                    WHEN type IN ('ADJUST_OUT','RESERVE','ACTUAL') THEN -amount END), 0)`;

async function lockActiveLine(c, lineId) {
  const r = await c.query(
    `SELECT l.id FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id
     WHERE l.id = $1 AND p.status = 'ACTIVE' FOR UPDATE OF l`,
    [lineId],
  );
  if (!r.rows[0]) throw new HttpError(404, 'LINE_NOT_ACTIVE', 'Dòng ngân sách không tồn tại hoặc chưa đang hiệu lực.');
}

async function hasEnough(c, lineId, amount) {
  const r = await c.query(
    `SELECT (${REMAINING_SQL} >= $2::numeric) AS ok, ${REMAINING_SQL}::float8 AS remaining
     FROM budget_ledger WHERE line_id = $1`,
    [lineId, amount],
  );
  return { ok: Boolean(r.rows[0].ok), remaining: Number(r.rows[0].remaining) };
}

// Ghi tạm giữ trên dòng đang hiệu lực. Nơi gọi chịu trách nhiệm kiểm tra quyền và mở giao dịch.
async function reserve(c, userId, b) {
  await lockActiveLine(c, b.lineId);
  const bal = await hasEnough(c, b.lineId, b.amount);
  if (!bal.ok) throw new HttpError(422, 'BUDGET_INSUFFICIENT', E6_MESSAGE);
  await c.query(
    `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
     VALUES ($1,'RESERVE',$2,$3,$4,$5,$6)`,
    [b.lineId, b.amount, b.refType, b.refId, b.note || null, userId],
  );
  await audit(c, userId, 'RESERVE', 'budget_line', b.lineId, { remaining: bal.remaining }, b);
}

// Trả lại phần đang giữ của một hồ sơ. Nơi gọi chịu trách nhiệm kiểm quyền và mở giao dịch.
async function release(c, userId, b) {
  await c.query('SELECT id FROM budget_lines WHERE id = $1 FOR UPDATE', [b.lineId]);
  const r = await c.query(
    `SELECT COALESCE(SUM(CASE WHEN type = 'RESERVE' THEN amount WHEN type = 'RELEASE' THEN -amount END), 0)
              >= $4::numeric AS ok
     FROM budget_ledger WHERE line_id = $1 AND ref_type = $2 AND ref_id = $3`,
    [b.lineId, b.refType, b.refId, b.amount],
  );
  if (!r.rows[0].ok) throw new HttpError(422, 'RELEASE_EXCEEDS_RESERVED', 'Số hoàn trả lớn hơn số đang tạm giữ của hồ sơ này.');
  await c.query(
    `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
     VALUES ($1,'RELEASE',$2,$3,$4,$5,$6)`,
    [b.lineId, b.amount, b.refType, b.refId, b.note || null, userId],
  );
  await audit(c, userId, 'RELEASE', 'budget_line', b.lineId, null, b);
}

// Dòng đang hiệu lực của các Phòng ban, kèm số còn lại, cho nơi đề nghị chi.
async function activeLines(c, divisions, fromYear) {
  const r = await c.query(
    `SELECT l.id AS "lineId", p.year, p.division, l.cost_code AS "costCode", l.cost_center AS "costCenter",
            l.project_code AS "projectCode", l.expense_type AS "expenseType",
            (SELECT name FROM public_cost_codes WHERE code = l.cost_code) AS "costName",
            COALESCE(SUM(CASE WHEN g.type IN ('APPROVE','ADJUST_IN','RELEASE') THEN g.amount
                              WHEN g.type IN ('ADJUST_OUT','RESERVE','ACTUAL') THEN -g.amount END), 0)::float8 AS remaining
     FROM budget_lines l
     JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
     LEFT JOIN budget_ledger g ON g.line_id = l.id
     WHERE p.division = ANY($1) AND p.year >= $2
     GROUP BY l.id, p.id
     ORDER BY p.year, p.division, l.cost_code, l.cost_center`,
    [divisions, fromYear],
  );
  return r.rows;
}

const moveSchema = z.object({
  lineId: z.number().int(),
  amount: z.number().min(0.01).max(1e15),
  refType: z.string().min(1).max(50),
  refId: z.string().min(1).max(100),
  note: z.string().max(500).nullish(),
});

ledgerRouter.post(
  '/reserve',
  requirePermission('budget_ledger.post'),
  h(async (req, res) => {
    const user = req.user;
    const b = moveSchema.parse(req.body);
    await tx(async (c) => {
      await lockActiveLine(c, b.lineId);
      const d = await c.query('SELECT p.division FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id WHERE l.id = $1', [b.lineId]);
      assertWriteDivision(user, d.rows[0].division);
      await reserve(c, user.id, b);
    });
    res.status(201).json({ ok: true });
  }),
);

ledgerRouter.post(
  '/release',
  requirePermission('budget_ledger.post'),
  h(async (req, res) => {
    const user = req.user;
    const b = moveSchema.parse(req.body);
    await tx(async (c) => {
      await lockActiveLine(c, b.lineId);
      const d = await c.query('SELECT p.division FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id WHERE l.id = $1', [b.lineId]);
      assertWriteDivision(user, d.rows[0].division);
      await release(c, user.id, b);
    });
    res.status(201).json({ ok: true });
  }),
);

ledgerRouter.get(
  '/',
  requirePermission('budget_ledger.view'),
  h(async (req, res) => {
    const q = z
      .object({ lineId: z.coerce.number().int().optional(), limit: z.coerce.number().int().min(1).max(500).default(200) })
      .parse(req.query);
    const params = [q.limit];
    const filters = [];
    if (q.lineId) {
      params.push(q.lineId);
      filters.push(`g.line_id = $${params.length}`);
    }
    const scope = viewDivisions(req.user);
    if (scope) {
      params.push(scope);
      filters.push(`p.division = ANY($${params.length})`);
    }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    const r = await pool.query(
      `SELECT g.id, g.line_id AS "lineId", g.type, g.amount::float8 AS amount, g.ref_type AS "refType",
              g.ref_id AS "refId", g.note, g.created_at AS "createdAt", u.full_name AS "actorName",
              l.cost_code AS "costCode", l.cost_center AS "costCenter", p.division, p.year
       FROM budget_ledger g
       JOIN budget_lines l ON l.id = g.line_id
       JOIN budget_plans p ON p.id = l.plan_id
       LEFT JOIN public_users u ON u.id = g.created_by
       ${where}
       ORDER BY g.id DESC LIMIT $1`,
      params,
    );
    res.json(r.rows);
  }),
);

// Phòng ban, năm, mã chi phí của một dòng, để module khác kiểm trước khi giữ chỗ.
async function lineInfo(c, lineId) {
  const r = await c.query(
    `SELECT p.division, p.year, l.cost_code AS "costCode"
     FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id WHERE l.id = $1`,
    [lineId],
  );
  return r.rows[0] || null;
}

module.exports = { ledgerRouter, lockActiveLine, hasEnough, lineInfo, release, reserve, activeLines };
