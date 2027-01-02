// GĐNV/TPNV giao từng Main Item hoặc mã chi phí cho chuyên viên; chuyên viên nộp phần mình.
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertWriteDivision, requirePermission, usersWithPermission } = require('../identity/index');
const { onMainItemRenamed } = require('../catalog/index');
const { announce } = require('../platform/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { EDITABLE, assertNotes, assertYearOpen, assignmentsOf, loadLines, loadPlan } = require('./repo');
const { clashes, inScope } = require('./scope');
const { leadersOf, mail } = require('./notify');
const { isIsoDate } = require('../../shared/dates');

// Phân công giữ tên Main Item nên đổi theo khi Danh mục đổi tên.
onMainItemRenamed((c, from, to) => c.query('UPDATE budget_assignments SET budget_level = $2 WHERE budget_level = $1', [from, to]));

const idOf = (value) => z.coerce.number().int().positive().parse(value);

const assignSchema = z.object({
  userId: z.number().int().positive(),
  budgetLevel: z.string().trim().min(1).max(200).nullish(),
  costCode: z.string().trim().min(1).max(50).nullish(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoDate, 'Ngày không tồn tại.').nullish(),
  // Thu hồi luôn các phần đang trùng rồi giao.
  replace: z.boolean().optional(),
}).refine((b) => Boolean(b.budgetLevel) !== Boolean(b.costCode), 'Chọn một Main Item hoặc một mã chi phí.');

async function editablePlan(c, id, user) {
  const plan = await loadPlan(c, id, true);
  await assertYearOpen(c, plan.year, user);
  if (!EDITABLE.includes(plan.status)) throw new HttpError(409, 'LOCKED', 'Phiếu đã gửi duyệt hoặc đang hiệu lực.');
  return plan;
}

// Người trong Phòng ban có quyền lập phiếu.
const assignees = async (c, division) => (await usersWithPermission(c, 'budget_plan.edit'))
  .filter((u) => u.divisions.includes(division));

const findAssignment = async (c, planId, id) => {
  const found = (await assignmentsOf(c, planId)).find((a) => a.id === id);
  if (!found) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy việc được giao.');
  return found;
};

const scopeName = (a) => a.costCode || a.budgetLevel;
const day = (s) => s.split('-').reverse().join('/');

function registerAssignments(router) {
  router.get('/:id/assignees', requirePermission('budget_plan.assign'), h(async (req, res) => {
    const plan = await loadPlan(pool, idOf(req.params.id));
    assertWriteDivision(req.user, plan.division);
    res.json((await assignees(pool, plan.division)).map((u) => ({ id: u.id, fullName: u.fullName })));
  }));

  router.post('/:id/assignments', requirePermission('budget_plan.assign'), h(async (req, res) => {
    const id = idOf(req.params.id);
    const body = assignSchema.parse(req.body);
    await tx(async (c) => {
      const plan = await editablePlan(c, id, req.user);
      assertWriteDivision(req.user, plan.division);
      if (!(await assignees(c, plan.division)).some((u) => u.id === body.userId)) {
        throw new HttpError(400, 'BAD_USER', 'Người này không có quyền lập phiếu của Phòng ban.');
      }
      const same = (a) => (body.costCode ? a.costCode === body.costCode : a.budgetLevel === body.budgetLevel);
      const current = await assignmentsOf(c, id);
      const levels = new Map((await c.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
      if (current.some((x) => same(x) && x.userId === body.userId)) throw new HttpError(409, 'DUPLICATE', 'Người này đã được giao phần này.');
      const taken = [...new Set([...current.filter(same), ...clashes(current, body, levels)])];
      if (taken.length && !body.replace) {
        throw new HttpError(409, 'OVERLAP', `Trùng dòng với phần ${scopeName(taken[0])} đã giao cho ${taken[0].userName}. Thu hồi phần đó trước khi giao.`);
      }
      for (const old of taken) {
        await c.query('UPDATE budget_assignments SET revoked_at = now() WHERE id = $1', [old.id]);
        await audit(c, req.user.id, 'PLAN_UNASSIGN', 'budget_plan', id, { userId: old.userId, scope: scopeName(old) }, null);
      }
      await c.query(
        'INSERT INTO budget_assignments (plan_id, user_id, budget_level, cost_code, due_at, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
        [id, body.userId, body.budgetLevel || null, body.costCode || null, body.dueAt || null, req.user.id],
      );
      await audit(c, req.user.id, 'PLAN_ASSIGN', 'budget_plan', id, null, body);
      await announce(c, `Được giao lập ngân sách năm ${plan.year}`, `Phiếu #${id}, phần ${body.costCode || body.budgetLevel}.`, req.user.id);
      await mail(c, [body.userId], {
        subject: `Bạn được giao lập ngân sách ${plan.division} năm ${plan.year}`,
        body: `Phần được giao: ${body.costCode || body.budgetLevel}.${body.dueAt ? ` Hạn nộp: ${day(body.dueAt)}.` : ''}`,
        path: `/plans/${id}`,
      });
    });
    res.status(201).json({ ok: true });
  }));

  router.delete('/:id/assignments/:aid', requirePermission('budget_plan.assign'), h(async (req, res) => {
    const id = idOf(req.params.id);
    await tx(async (c) => {
      const plan = await editablePlan(c, id, req.user);
      assertWriteDivision(req.user, plan.division);
      const a = await findAssignment(c, id, idOf(req.params.aid));
      await c.query('UPDATE budget_assignments SET revoked_at = now() WHERE id = $1', [a.id]);
      await audit(c, req.user.id, 'PLAN_UNASSIGN', 'budget_plan', id, { userId: a.userId, scope: scopeName(a) }, null);
    });
    res.json({ ok: true });
  }));

  router.post('/:id/assignments/:aid/submit', requirePermission('budget_plan.edit'), h(async (req, res) => {
    const id = idOf(req.params.id);
    await tx(async (c) => {
      const plan = await editablePlan(c, id, req.user);
      const a = await findAssignment(c, id, idOf(req.params.aid));
      if (a.userId !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'Chỉ người được giao nộp được phần này.');
      if (a.submittedAt) throw new HttpError(409, 'BAD_STATE', 'Phần này đã nộp.');
      const lines = await loadLines(c, id);
      if (!lines.some((l) => inScope([a], l))) throw new HttpError(400, 'NO_LINES', 'Phần được giao chưa có dòng dự toán.');
      await assertNotes(c, plan, lines, (l) => inScope([a], l));
      await c.query('UPDATE budget_assignments SET submitted_at = now() WHERE id = $1', [a.id]);
      await audit(c, req.user.id, 'PLAN_PART_SUBMIT', 'budget_plan', id, null, { scope: scopeName(a) });
      await mail(c, (await leadersOf(c, [plan.division])).filter((u) => u !== req.user.id), {
        subject: `${a.userName} đã nộp phần ${scopeName(a)}, ngân sách ${plan.division} năm ${plan.year}`,
        body: `Phiếu #${id} có phần chờ bạn rà soát.`,
        path: `/plans/${id}`,
      });
    });
    res.json({ ok: true });
  }));

  router.post('/:id/assignments/:aid/return', requirePermission('budget_plan.assign'), h(async (req, res) => {
    const id = idOf(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Cần nhập lý do trả lại.').max(1000) }).parse(req.body);
    await tx(async (c) => {
      const plan = await editablePlan(c, id, req.user);
      assertWriteDivision(req.user, plan.division);
      const a = await findAssignment(c, id, idOf(req.params.aid));
      if (!a.submittedAt) throw new HttpError(409, 'BAD_STATE', 'Phần này chưa nộp.');
      await c.query('UPDATE budget_assignments SET submitted_at = NULL WHERE id = $1', [a.id]);
      await audit(c, req.user.id, 'PLAN_PART_RETURN', 'budget_plan', id, { scope: scopeName(a) }, { reason });
      await mail(c, [a.userId], {
        subject: `Trả lại phần ${scopeName(a)}, ngân sách ${plan.division} năm ${plan.year}`,
        body: `Lý do: ${reason}`,
        path: `/plans/${id}`,
      });
    });
    res.json({ ok: true });
  }));
}

module.exports = { registerAssignments };
