// Tổng quan luồng phê duyệt: mẫu đã cấu hình và hồ sơ đang chạy. Lớp lắp ráp, mỗi module tự đọc bảng của mình.
const { Router } = require('express');
const budget = require('./modules/budget/index');
const review = require('./modules/review/index');
const suppliers = require('./modules/suppliers/index');
const { authenticate, requirePermission } = require('./modules/identity/index');
const { REVIEW_TYPES, allTemplates, namedOn, roleStepHolders } = require('./modules/workflow/index');
const { pool } = require('./shared/db');
const { h } = require('./shared/http');

const FLOW_TYPES = ['budget_plan', 'budget_adjustment', 'supplier', 'supplier_evaluation', 'supplier_list', ...REVIEW_TYPES];
// Trạng thái đang đứng ở một bước của luồng; còn lại là chờ ngoài luồng (rà soát, chờ ký).
const ON_STEP = ['PENDING', 'CHO_DUYET'];

const flowMonitorRouter = Router();
flowMonitorRouter.use(authenticate);

flowMonitorRouter.get(
  '/',
  requirePermission('workflow.configure'),
  h(async (_req, res) => {
    const users = (await pool.query('SELECT id, full_name AS "fullName" FROM public_users')).rows;
    const names = new Map(users.map((u) => [u.id, u.fullName.replace(/\s*\(.*\)$/, '')]));
    const cache = new Map();
    const holders = async (step, division) => {
      const key = `${step.role}|${namedOn(step).join(',')}|${division || ''}`;
      if (!cache.has(key)) cache.set(key, (await roleStepHolders(pool, step, division)).map((id) => names.get(id)).filter(Boolean));
      return cache.get(key);
    };

    const templates = [];
    for (const t of await allTemplates(pool, FLOW_TYPES)) {
      const division = t.scopeType === 'DIVISION' ? t.scopeValue : null;
      const vacant = [];
      const steps = [];
      for (const s of t.steps) {
        const people = await holders(s, division);
        if (!people.length) vacant.push(s.name);
        steps.push({ name: s.name, role: s.role, kind: s.kind, slaDays: s.slaDays || null, externalRole: s.externalRole || null, people });
      }
      templates.push({
        type: t.type, scopeType: t.scopeType, scopeValue: t.scopeValue, approval: t.approval,
        hasSignedMode: t.type === 'budget_plan' || REVIEW_TYPES.includes(t.type),
        updatedAt: t.updatedAt || null, updatedByName: t.updatedByName || null,
        steps, vacant,
      });
    }

    const rows = [...await budget.runningFlows(pool), ...await suppliers.runningFlows(pool), ...await review.runningFlows(pool)];
    const now = new Date();
    const running = [];
    for (const r of rows) {
      const step = ON_STEP.includes(r.status) ? r.flow?.[r.stepIndex] : null;
      const dueAt = step?.dueAt || r.dueAt || null;
      running.push({
        type: r.type, id: r.id, code: r.code || `#${r.id}`, division: r.division || null, status: r.status,
        since: r.since, dueAt, overdue: Boolean(dueAt) && new Date(dueAt) < now,
        stepName: step?.name || null, stepNo: step ? r.stepIndex + 1 : null, stepCount: step ? r.flow.length : null,
        people: step ? await holders(step, r.division) : [],
        steps: step ? r.flow.map((s) => ({ name: s.name, role: s.role, kind: s.kind || null })) : [],
      });
    }
    running.sort((a, b) => Number(b.overdue) - Number(a.overdue) || new Date(a.since) - new Date(b.since));
    res.json({ templates, running });
  }),
);

module.exports = { flowMonitorRouter };
