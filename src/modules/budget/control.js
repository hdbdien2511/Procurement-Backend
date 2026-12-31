const { Router } = require('express');
const { z } = require('zod');
const { authenticate, requirePermission, viewDivisions } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');

const controlRouter = Router();
controlRouter.use(authenticate);

controlRouter.get(
  '/',
  requirePermission('budget_control.view'),
  h(async (req, res) => {
    const user = req.user;
    const q = z.object({ year: z.coerce.number().int().optional(), division: z.string().optional() }).parse(req.query);
    const params = [];
    const where = [];
    if (q.year) { params.push(q.year); where.push(`p.year = $${params.length}`); }
    if (q.division) { params.push(q.division); where.push(`p.division = $${params.length}`); }
    const scope = viewDivisions(user);
    if (scope) {
      params.push(scope);
      where.push(`p.division = ANY($${params.length})`);
    }
    const r = await pool.query(
      `SELECT l.id AS "lineId", p.id AS "planId", p.year, p.division,
              (SELECT group_name FROM public_divisions WHERE code = p.division) AS "groupName",
              l.cost_code AS "costCode", l.cost_center AS "costCenter", l.project_code AS "projectCode",
              l.expense_type AS "expenseType",
              (SELECT name FROM public_cost_codes WHERE code = l.cost_code) AS "costName",
              (SELECT budget_level FROM public_cost_codes WHERE code = l.cost_code) AS "budgetLevel",
              COALESCE(SUM(CASE WHEN g.type IN ('APPROVE','ADJUST_IN') THEN g.amount
                                WHEN g.type = 'ADJUST_OUT' THEN -g.amount END), 0)::float8 AS budget,
              -- Số gốc giữ nguyên; thay đổi trong năm tách theo loại đề nghị.
              COALESCE(SUM(CASE WHEN g.type = 'APPROVE' THEN g.amount END), 0)::float8 AS original,
              COALESCE(SUM(CASE WHEN a.type = 'SUPPLEMENT' THEN (CASE g.type WHEN 'ADJUST_IN' THEN g.amount WHEN 'ADJUST_OUT' THEN -g.amount END) END), 0)::float8 AS supplement,
              COALESCE(SUM(CASE WHEN a.type = 'TRANSFER' THEN (CASE g.type WHEN 'ADJUST_IN' THEN g.amount WHEN 'ADJUST_OUT' THEN -g.amount END) END), 0)::float8 AS transfer,
              COALESCE(SUM(CASE WHEN a.type = 'ADJUST' THEN (CASE g.type WHEN 'ADJUST_IN' THEN g.amount WHEN 'ADJUST_OUT' THEN -g.amount END) END), 0)::float8 AS adjust,
              COALESCE(SUM(CASE WHEN g.type = 'RESERVE' THEN g.amount
                                WHEN g.type = 'RELEASE' THEN -g.amount END), 0)::float8 AS reserved,
              COALESCE(SUM(CASE WHEN g.type = 'ACTUAL' THEN g.amount END), 0)::float8 AS actual
       FROM budget_lines l
       JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
       LEFT JOIN budget_ledger g ON g.line_id = l.id
       LEFT JOIN budget_adjustments a ON g.ref_type = 'budget_adjustment' AND a.id::text = g.ref_id::text
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       GROUP BY l.id, p.id
       ORDER BY p.year DESC, p.division, l.cost_code, l.cost_center`,
      params,
    );
    const rows = r.rows.map((x) => ({
      ...x,
      remaining: Math.round((x.budget - x.reserved - x.actual) * 100) / 100,
    }));
    const totals = rows.reduce(
      (t, x) => ({
        original: t.original + x.original,
        supplement: t.supplement + x.supplement,
        transfer: t.transfer + x.transfer,
        adjust: t.adjust + x.adjust,
        budget: t.budget + x.budget,
        reserved: t.reserved + x.reserved,
        actual: t.actual + x.actual,
        remaining: t.remaining + x.remaining,
      }),
      { original: 0, supplement: 0, transfer: 0, adjust: 0, budget: 0, reserved: 0, actual: 0, remaining: 0 },
    );
    res.json({ rows, totals });
  }),
);

module.exports = { controlRouter };
