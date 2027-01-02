// Đang ở bước nào trong 11 bước, chờ ai, hạn nào. Suy ra từ kỳ, phiếu, giao việc, luồng đã cấu hình, gói trình.
const { z } = require('zod');
const { entriesOf } = require('../audit/index');
const { assertViewDivision, can, holdersOf, requirePermission, roleHolders } = require('../identity/index');
const { buildFlow, getPlanOptions, listTemplates, defaultSteps, pickTemplate, planOptions, roleStepHolders } = require('../workflow/index');
const { pool } = require('../../shared/db');
const { h } = require('../../shared/http');
const { config } = require('../../shared/config');
const { leadersOf, withPermission } = require('./notify');
const { deadlineKey } = require('./reminder-rules');
const { DONE, STEPS, currentStep, daysLeft, flowStepNo } = require('./progress-rules');
const { assignmentsOf, loadLines } = require('./repo');

const DEADLINE_OF = { 3: 'departmentSubmit', 4: 'departmentSubmit', 5: 'departmentSubmit', 6: 'fadReview', 7: 'groupApproval', 8: 'groupApproval', 9: 'seniorApproval', 10: 'seniorApproval' };

const day = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }) : null);
const unique = (list) => [...new Set(list)];

// Người lập, người duyệt phát hành của kỳ: đích danh, không thì người giữ vai trò đặt trong luồng và có quyền quản lý kỳ.
async function cyclePeople(c, options, kind) {
  const chosen = [].concat(options[`${kind}UserId`] || []).filter(Boolean);
  if (chosen.length) return chosen;
  const managers = unique([
    ...await withPermission(c, 'budget_cycle.manage'),
    ...(await holdersOf(c, 'budget_cycle.manage')).map((u) => u.id),
  ]);
  if (!options[`${kind}Role`]) return managers;
  const holders = await roleHolders(c, options[`${kind}Role`], null);
  return managers.filter((id) => holders.includes(id));
}

async function flowOf(c, plan, template, division, lines) {
  if (plan?.flow?.length) return plan.flow;
  return buildFlow(template?.steps || defaultSteps('budget_plan', config.adHocThreshold), {
    amount: lines.reduce((sum, l) => sum + l.amount, 0),
    hasNew: lines.some((l) => l.expenseType === 'NEW'),
    consultGroups: unique(lines.map((l) => l.consultGroup).filter(Boolean)),
  });
}

async function progressOf(c, { year, division }) {
  const cycle = (await c.query('SELECT id, status, deadlines, publish_request AS request FROM budget_cycles WHERE year = $1', [year])).rows[0];
  const row = (await c.query(
    "SELECT * FROM budget_plans WHERE year = $1 AND division = $2 AND status <> 'CANCELLED' ORDER BY id DESC LIMIT 1", [year, division],
  )).rows[0];
  const plan = row ? { status: row.status, fadDraft: row.fad_draft, flow: row.flow, stepIndex: row.step_index } : null;
  const assignments = row ? await assignmentsOf(c, row.id) : [];
  const lines = row ? await loadLines(c, row.id) : [];
  const edits = row ? await entriesOf(c, 'budget_plan', row.id, ['PLAN_UPDATE', 'PLAN_IMPORT']) : [];
  const pack = row ? (await c.query(
    `SELECT id, status, level, created_at AS "createdAt" FROM budget_packages
     WHERE year = $1 AND snapshot @> jsonb_build_array(jsonb_build_object('planId', $2::int)) ORDER BY version DESC LIMIT 1`,
    [year, row.id],
  )).rows[0] : null;
  const pendingPublish = Boolean(cycle?.request?.divisions?.includes(division));
  const current = currentStep({ plan, pendingPublish, assignments, edited: edits.length > 0, pack });

  const groupName = (await c.query('SELECT group_name AS "groupName" FROM public_divisions WHERE code = $1', [division])).rows[0]?.groupName;
  const template = pickTemplate(await listTemplates(c, 'budget_plan'), { division, groupName });
  const options = planOptions(template?.options);
  const company = await getPlanOptions(c, {});
  const flow = await flowOf(c, row, template, division, lines);

  // Người của từng bước.
  const ids = {};
  ids[1] = await cyclePeople(c, options, 'draft');
  ids[2] = (await cyclePeople(c, options, 'publish')).filter((id) => id !== cycle?.request?.by);
  ids[3] = await leadersOf(c, [division]);
  ids[4] = unique((current === 4 && assignments.some((a) => !a.submittedAt) ? assignments.filter((a) => !a.submittedAt) : assignments).map((a) => a.userId));
  const doneAt = {};
  for (const no of [5, 6, 7, 8]) {
    const steps = flow.map((s, i) => ({ s, i })).filter(({ i }) => flowStepNo(flow, i) === no);
    const people = [];
    for (const { s, i } of steps) {
      if (s.actorId && plan?.status !== 'RETURNED' && i < (row?.status === 'PENDING' ? row.step_index : flow.length)) people.push(s.actorId);
      else people.push(...await roleStepHolders(c, s, division));
    }
    ids[no] = unique(people);
    doneAt[no] = steps.map(({ s }) => s.at).filter(Boolean).pop() || null;
  }
  const packagers = await withPermission(c, 'budget_package.manage');
  ids[9] = packagers;
  ids[10] = packagers;
  ids[11] = company.applyUserId ? [].concat(company.applyUserId) : await withPermission(c, 'budget_plan.apply');

  // Ngày xong lấy từ nhật ký và dữ liệu đã có.
  if (cycle) {
    const released = await entriesOf(c, 'budget_cycle', cycle.id, ['CYCLE_PUBLISH_REQUEST', 'CYCLE_PUBLISH']);
    const publish = released.find((e) => e.action === 'CYCLE_PUBLISH' && e.after?.plans?.some((p) => p.division === division));
    doneAt[1] = publish?.before?.at || publish?.createdAt || null;
    doneAt[2] = publish?.createdAt || null;
  }
  if (row) {
    const assigned = await entriesOf(c, 'budget_plan', row.id, ['PLAN_ASSIGN']);
    doneAt[3] = (assigned.at(-1) || edits.at(-1))?.createdAt || null;
    doneAt[4] = assignments.map((a) => a.submittedAt).filter(Boolean).sort((a, b) => new Date(a) - new Date(b)).pop() || null;
    doneAt[9] = pack?.createdAt || null;
    if (pack) {
      doneAt[10] = (await c.query("SELECT recorded_at AS at FROM budget_package_decisions WHERE package_id = $1 AND level = 'AGM'", [pack.id])).rows[0]?.at || null;
    }
    doneAt[11] = (await entriesOf(c, 'budget_plan', row.id, ['PLAN_APPLY']))[0]?.createdAt || null;
  }

  const deadlines = cycle?.deadlines || {};
  const dueOf = (no) => {
    if (no === 4) {
      const own = assignments.filter((a) => !a.submittedAt && a.dueAt).map((a) => a.dueAt).sort()[0];
      if (own) return own;
    }
    const at = flow.findIndex((_s, i) => flowStepNo(flow, i) === no);
    const key = no === 7 && at >= 0 ? deadlineKey({ status: 'PENDING', flow, stepIndex: at }) : DEADLINE_OF[no];
    return deadlines[key] || null;
  };

  const everyone = unique(Object.values(ids).flat());
  const names = new Map((await c.query('SELECT id, full_name AS "fullName" FROM public_users WHERE id = ANY($1)', [everyone])).rows
    .map((u) => [u.id, u.fullName.replace(/\s*\(.*\)$/, '')]));
  const at = current ?? 0;
  const steps = STEPS.map((s) => {
    const state = s.step < at ? 'done' : s.step === at ? 'current' : 'todo';
    return {
      ...s,
      people: (ids[s.step] || []).map((id) => names.get(id)).filter(Boolean),
      state,
      doneAt: state === 'done' ? doneAt[s.step] || null : null,
      dueAt: state === 'done' ? null : dueOf(s.step),
    };
  });
  const now = at >= 1 && at < DONE ? steps[at - 1] : null;
  return {
    year, division,
    planId: row?.id || null,
    current: now ? now.step : null,
    done: at ? at - 1 : 0,
    finished: at === DONE,
    rejected: current === null,
    waiting: now ? now.people : [],
    deadline: now?.dueAt || null,
    daysLeft: now ? daysLeft(now.dueAt, day(new Date())) : null,
    next: now ? steps[now.step] || null : null,
    steps,
  };
}

const query = z.object({ year: z.coerce.number().int(), division: z.string().min(1).max(50) });

// Đăng ký trước '/:id'.
function registerProgress(router) {
  router.get('/progress', requirePermission('budget_plan.view'), h(async (req, res) => {
    const q = query.parse(req.query);
    if (!can(req.user, 'budget_cycle.manage')) assertViewDivision(req.user, q.division);
    res.json(await progressOf(pool, q));
  }));
}

module.exports = { registerProgress };
