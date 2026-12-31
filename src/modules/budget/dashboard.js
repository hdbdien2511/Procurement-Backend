// Tiến độ kỳ ngân sách theo phạm vi của người xem: hạn, trạng thái phiếu, việc đang chờ mình.
const express = require('express');
const { z } = require('zod');
const { authenticate, can, requirePermission, viewDivisions } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');
const { approversOf } = require('./notify');
const { seesDrafts } = require('./repo');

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
  res.json({ cycle, counts, notStarted: divisions.filter((d) => !started.has(d)).sort(), mine, pack });
}));

module.exports = { dashboardRouter };
