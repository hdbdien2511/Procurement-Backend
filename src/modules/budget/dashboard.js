// Tiến độ kỳ ngân sách theo phạm vi của người xem: hạn, trạng thái phiếu, việc đang chờ mình.
const express = require('express');
const { z } = require('zod');
const { authenticate, can, requirePermission, viewDivisions } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');
const { approversOf } = require('./notify');
const { assignmentsOf, comparison, loadLines, seesDrafts } = require('./repo');
const { restrictionOf, inScope, missingNotes } = require('./scope');
const { summarize } = require('./dashboard-rules');

const dashboardRouter = express.Router();
dashboardRouter.use(authenticate);

dashboardRouter.get('/', requirePermission('budget_plan.view'), h(async (req, res) => {
  const user = req.user;
  const year = z.coerce.number().int().min(2000).max(2100).parse(req.query.year);
  const scope = viewDivisions(user);
  const cycle = (await pool.query('SELECT status, deadlines FROM budget_cycles WHERE year = $1', [year])).rows[0] || null;
  const plans = (await pool.query(
    `SELECT id, division, status, flow, step_index FROM budget_plans
     WHERE year = $1 AND status <> 'CANCELLED' AND ($2::text[] IS NULL OR division = ANY($2)) AND ($3 OR NOT fad_draft) ORDER BY division`,
    [year, scope, seesDrafts(user)],
  )).rows;
  const divisions = (await pool.query(
    'SELECT code FROM public_divisions WHERE active AND budget_control AND ($1::text[] IS NULL OR code = ANY($1))', [scope],
  )).rows.map((r) => r.code);
  const mine = [];
  for (const plan of plans) {
    const waiting = plan.status === 'PENDING' && can(user, 'budget_plan.approve') && (await approversOf(pool, plan)).includes(user.id);
    const toFill = ['DRAFT', 'RETURNED'].includes(plan.status) && can(user, 'budget_plan.edit') && user.divisions.includes(plan.division);
    if (waiting || toFill) mine.push({ id: plan.id, division: plan.division, status: plan.status });
  }
  const counts = {};
  for (const p of plans) counts[p.status] = (counts[p.status] || 0) + 1;
  const started = new Set(plans.map((p) => p.division));
  // Gói trình chỉ người lập hoặc ghi quyết định mới xem.
  const pack = can(user, 'budget_package.manage', 'budget_package.decide')
    ? (await pool.query('SELECT version, status, level FROM budget_packages WHERE year = $1 ORDER BY version DESC LIMIT 1', [year])).rows[0] || null
    : null;
  // Số của từng phiếu, giới hạn theo phần được giao.
  const levels = new Map((await pool.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
  const prior = (await pool.query(
    'SELECT division, cost_code, month, amount::float8 AS amount FROM budget_actuals WHERE year = $1 AND ($2::text[] IS NULL OR division = ANY($2))',
    [year - 1, scope],
  )).rows;
  const detail = [];
  for (const p of plans) {
    const lines = await loadLines(pool, p.id);
    const assignments = await assignmentsOf(pool, p.id);
    const restriction = restrictionOf(assignments, user);
    const seen = (l) => !restriction || inScope(restriction, l);
    const info = await comparison(pool, { ...p, year }, lines);
    const files = (await pool.query(
      `SELECT DISTINCT file_group, cost_code AS "costCode" FROM budget_attachments WHERE plan_id = $1 AND category = 'EVIDENCE'`, [p.id],
    )).rows;
    detail.push({
      id: p.id, division: p.division, status: p.status, lines, restriction,
      actuals: prior.filter((a) => a.division === p.division)
        .map((a) => ({ costCode: a.cost_code, budgetLevel: levels.get(a.cost_code), amount: a.amount })),
      missingNotes: info?.rows ? missingNotes(lines, info.rows, seen).length : 0,
      evidence: files.filter((f) => !f.costCode || seen({ costCode: f.costCode, budgetLevel: levels.get(f.costCode) })).length,
      assignments: restriction || assignments,
    });
  }
  const figures = { ...summarize(detail), actualMonths: new Set(prior.map((a) => a.month)).size };
  res.json({ divisionCount: divisions.length, figures, cycle, counts, notStarted: divisions.filter((d) => !started.has(d)).sort(), mine, pack });
}));

module.exports = { dashboardRouter };
