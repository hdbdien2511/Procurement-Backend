const { Router } = require('express');
const { z } = require('zod');
const { audit, entriesOf } = require('../audit/index');
const { EXPENSE_TYPES, activeCodes, createCodes, fillBudgetLevel, knownCodes, activeRates, priceLine } = require('../catalog/index');
const { assertViewDivision, assertWriteDivision, authenticate, can, requirePermission, viewDivisions } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { MESSAGES, advance, failAllowed, blockReason, assertCanDecide, startFlow, describeFlow, externalBlock, externalInfo, getPlanOptions, history, planOptions, record, isNamed, namedIds, sendBack, returnTarget, adjustStep } = require('../workflow/index');
const { consolidate } = require('./consolidate');
const { personError } = require('./cycle-rules');
const { announce } = require('../platform/index');
const { rolesWithPermission } = require('../identity/index');
const { flowContext } = require('./context');
const { assertLines } = require('./lines');
const { codeErrors, lineKey, missingCodes, sumMonths, planSlot } = require('./validate');
const { planInSlot, replaceReturned } = require('./records');
const { registerSigning, signerInfo, signingInfo } = require('./signing');
const { registerExternal } = require('./external');
const { registerAssignments } = require('./assignments');
const { leadersOf, mail, notifyAdjusted, notifyPlan } = require('./notify');
const { EDITABLE, assertYearOpen, cycleLocked, assertNotPackaged, snapshotPlan, assertNotes, assignmentsOf, comparison, rebaseline, creatorsOf, editorIds, loadLines, loadPlan, assertVisible, seesDrafts, awaitingPublish } = require('./repo');
const { lineHistory } = require('./history-rules');
const { inScope, restrictionOf, viewRestrictionOf } = require('./scope');
const { stageOf } = require('./stage-rules');
const { referenceOf } = require('./reference');
const { worksheetOf } = require('./worksheet');
const { recordPlanChanges, registerHistory } = require('./changes');
const { registerProgress } = require('./progress');

const plansRouter = Router();
plansRouter.use(authenticate);
// Mọi đường dẫn theo mã phiếu đều chặn người không được xem bản nháp của FAD.
// Đọc mã đúng như route sẽ đọc (z.coerce.number): "0000000001", "1.0", "0x1", "%31" đều là phiếu 1.
function pathPlanId(path) {
  let first = String(path || '').split('/')[1] || '';
  try { first = decodeURIComponent(first); } catch { return null; }
  const id = Number(first);
  return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}
plansRouter.use((req, _res, next) => {
  const id = pathPlanId(req.path);
  if (!id) next();
  else assertVisible(pool, req.user, id).then(() => next(), next);
});
// Trước các route '/:id'.
registerHistory(plansRouter);
registerProgress(plansRouter);

// Mẫu ngân sách dùng mã có dấu chấm, ví dụ SW_1.1.
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9_.-]{0,29}$/;

const lineSchema = z.object({
  costCode: z.string().min(1),
  costCenter: z.string().min(1),
  projectCode: z.string().min(1).nullish(),
  amount: z.number().positive().max(1e15),
  currency: z.string().regex(/^[A-Z]{3}$/).nullish(),
  expenseType: z.enum(EXPENSE_TYPES).nullish(),
  months: z.array(z.number().min(0).max(1e15)).length(12).nullish(),
  attributes: z.record(z.string().max(500)).nullish(),
  justification: z.string().max(2000).nullish(),
});

const planSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  division: z.string().min(1),
  note: z.string().max(1000).nullish(),
  lines: z.array(lineSchema).min(1),
});

// Cột số tiền giữ 2 số lẻ, số VND làm tròn đến đồng và phải lớn hơn 0: 0.001 hay 12 tháng đều 0 là không hợp lệ.
const hasValue = (priced) => priced.amount > 0 && Math.round(priced.originalAmount * 100) > 0;
const NO_VALUE = 'số tiền quy đổi phải từ 1 đồng trở lên';

// lines.amount là nguyên tệ; cột amount luôn lưu VND theo tỷ giá hiện hành.
async function insertLines(c, planId, lines) {
  const rates = await activeRates(c);
  for (const [i, line] of lines.entries()) {
    const l = priceLine(rates, line.months ? { ...line, amount: sumMonths(line.months) } : line);
    if (!l) throw new HttpError(400, 'INVALID_CURRENCY', `Dòng ${i + 1}: loại tiền ${line.currency} không có hoặc đã ngừng dùng.`);
    if (!hasValue(l)) throw new HttpError(400, 'VALIDATION', `Dòng ${i + 1}: ${NO_VALUE}.`);
    await c.query(
      `INSERT INTO budget_lines (plan_id, cost_code, cost_center, project_code, amount, currency, fx_rate, original_amount, expense_type, monthly, attributes, justification)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, COALESCE($9::text, (SELECT expense_type FROM public_cost_codes WHERE code = $2)), $10, $11, $12)`,
      [planId, l.costCode, l.costCenter, l.projectCode || null, l.amount, l.currency, l.fxRate, l.originalAmount, l.expenseType || null,
        l.months || null, JSON.stringify(l.attributes || {}), l.justification?.trim() || null],
    );
  }
}

// Trả về các dòng của phiếu bị thay, để lịch sử so được số cũ.
async function freeSlot(c, year, division, userId) {
  const id = await replaceReturned(c, year, division);
  if (!id) return [];
  const reason = 'Được thay bằng phiếu mới.';
  await record(c, { type: 'budget_plan', id, step: 'REQUESTER', actorId: userId, decision: 'CANCEL', comment: reason });
  await audit(c, userId, 'PLAN_REPLACED', 'budget_plan', id, null, { status: 'CANCELLED', reason });
  return loadLines(c, id);
}

// Lịch sử số của phiếu vừa tạo: người tạo nhập số, không đòi lý do.
async function recordCreated(c, { id, year, division }, before, user) {
  await recordPlanChanges(c, { id, year, division, created_by: user.id }, before, await loadLines(c, id), { user, enforce: false });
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
    revision: p.revision,
    createdBy: p.created_by,
    createdAt: p.created_at,
    submittedAt: p.submitted_at,
    approvedAt: p.approved_at,
    fadDraft: p.fad_draft,
    fromCycle: p.from_cycle,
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
    if (!seesDrafts(user)) where.push('NOT p.fad_draft');
    const scope = viewDivisions(user);
    if (scope) {
      params.push(scope, namedIds(user));
      where.push(`(p.division = ANY($${params.length - 1}) OR EXISTS (SELECT 1 FROM jsonb_array_elements(p.flow) s WHERE (s->>'userId')::int = ANY($${params.length})))`);
    }
    const r = await pool.query(
      `SELECT p.*, COALESCE((SELECT SUM(amount) FROM budget_lines WHERE plan_id = p.id), 0)::float8 AS total
       FROM budget_plans p ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY p.year DESC, p.division`,
      params,
    );
    const items = [];
    for (const p of r.rows) {
      // Chờ bạn xử lý: đến lượt rà soát, hoặc chờ bạn đính bản ký.
      const signing = p.status === 'CHO_KY' && (await signingInfo(p, user)).canUploadSigned;
      const confirming = p.status === 'PENDING' && !externalBlock(p.flow, p.step_index, user, { creatorIds: p.from_cycle ? [] : [p.created_by], division: p.division, phase: 'confirm' });
      const canDecide = confirming || signing || (p.status === 'PENDING' && !blockReason(p.flow, p.step_index, user, {
        creatorIds: await creatorsOf(pool, p), division: p.division, type: 'budget_plan',
      }));
      const assignments = await assignmentsOf(pool, p.id);
      const limit = viewRestrictionOf(assignments, user, isNamed(p.flow, user));
      const total = limit ? (await loadLines(pool, p.id)).filter((l) => inScope(limit, l)).reduce((sum, l) => sum + l.amount, 0) : p.total;
      // Người được giao việc không xóa được phiếu, người chỉ xem một phần không kế thừa được.
      items.push({ ...planDto(p), total, canDecide, assignedOnly: Boolean(restrictionOf(assignments, user)), partial: Boolean(limit) });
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
      await assertYearOpen(c, body.year, user);
      const replaced = await freeSlot(c, body.year, body.division, user.id);
      const r = await c.query(
        'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.year, body.division, body.note || null, user.id],
      );
      const planId = r.rows[0].id;
      await insertLines(c, planId, body.lines);
      await recordCreated(c, { id: planId, year: body.year, division: body.division }, replaced, user);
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
      // Kế thừa là chép cả phiếu: người chỉ được xem một phần thì không chép được.
      if (viewRestrictionOf(await assignmentsOf(c, src.id), user)) {
        throw new HttpError(403, 'OUT_OF_SCOPE', 'Bạn chỉ xem được phần được giao, không kế thừa được cả phiếu.');
      }
      const lines = await loadLines(c, src.id);
      await assertLines(c, src.division, lines);
      await assertYearOpen(c, body.year, user);
      const replaced = await freeSlot(c, body.year, src.division, user.id);
      const r = await c.query(
        'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [body.year, src.division, `Kế thừa từ phiếu #${src.id} (${src.year})`, user.id],
      );
      const planId = r.rows[0].id;
      await insertLines(c, planId, lines.map((l) => ({ ...l, amount: l.originalAmount })));
      await recordCreated(c, { id: planId, year: body.year, division: src.division }, replaced, user);
      await audit(c, user.id, 'PLAN_CLONE', 'budget_plan', planId, null, { fromPlanId: src.id, year: body.year });
      return planId;
    });
    res.status(201).json({ id });
  }),
);

// Đặt trước '/:id' để không bị hiểu nhầm là mã phiếu. Phạm vi theo quyền xem của người gọi (BR-04).
plansRouter.get(
  '/consolidated',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const { year } = z.object({ year: z.coerce.number().int() }).parse(req.query);
    const scope = viewDivisions(req.user);
    const divisions = (await pool.query(
      `SELECT code, group_name AS "groupName" FROM public_divisions
       WHERE (active OR EXISTS (SELECT 1 FROM budget_plans p WHERE p.division = code AND p.year = $1 AND p.status NOT IN ('CANCELLED','REJECTED')))
         AND ($2::text[] IS NULL OR code = ANY($2))
       ORDER BY group_name NULLS LAST, code`,
      [year, scope],
    )).rows;
    const codes = divisions.map((d) => d.code);
    const plans = (await pool.query(
      `SELECT p.id, p.division, p.status, COALESCE((SELECT SUM(amount) FROM budget_lines WHERE plan_id = p.id), 0)::float8 AS total
       FROM budget_plans p WHERE p.year = $1 AND p.status NOT IN ('CANCELLED','REJECTED') AND p.division = ANY($2) AND ($3 OR NOT p.fad_draft)`,
      [year, codes, seesDrafts(req.user)],
    )).rows;
    const all = (await pool.query(
      `SELECT p.id AS "planId", p.division, l.cost_code AS "costCode", l.amount::float8 AS amount,
              (SELECT budget_level FROM public_cost_codes WHERE code = l.cost_code) AS "budgetLevel"
       FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id
       WHERE p.year = $1 AND p.status NOT IN ('CANCELLED','REJECTED') AND p.division = ANY($2) AND ($3 OR NOT p.fad_draft)`,
      [year, codes, seesDrafts(req.user)],
    )).rows;
    // Người được ủy quyền chỉ cộng phần của mình.
    const limits = new Map();
    for (const plan of plans) {
      const limit = viewRestrictionOf(await assignmentsOf(pool, plan.id), req.user);
      if (!limit) continue;
      limits.set(plan.id, limit);
      plan.total = all.filter((l) => l.planId === plan.id && inScope(limit, l)).reduce((sum, l) => sum + l.amount, 0);
    }
    const lines = all.filter((l) => !limits.has(l.planId) || inScope(limits.get(l.planId), l));
    const applications = (await pool.query(
      `SELECT a.id, a.reference, a.plan_count AS "planCount", a.total::float8 AS total, a.applied_at AS "appliedAt", u.full_name AS "appliedBy"
       FROM budget_applications a JOIN public_users u ON u.id = a.applied_by WHERE a.year = $1 ORDER BY a.id`,
      [year],
    )).rows;
    res.json({ ...consolidate(divisions, plans, lines), applications: scope ? [] : applications });
  }),
);

// Chỉ áp dụng gói trình đã được ĐHĐCĐ duyệt. Mọi Phòng ban đã áp dụng thì khóa kỳ.
plansRouter.post(
  '/apply',
  requirePermission('budget_plan.apply'),
  h(async (req, res) => {
    const user = req.user;
    const body = z.object({ year: z.number().int().min(2000).max(2100) }).parse(req.body);
    if (!user.writeAll) throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Cần quyền ghi mọi Phòng ban để áp dụng ngân sách.');
    const count = await tx(async (c) => {
      const named = personError((await getPlanOptions(c, {})).applyUserId, namedIds(user), 'Áp dụng chính thức');
      if (named) throw new HttpError(403, named.code, named.message);
      const approved = (await c.query(
        `SELECT p.id, p.version, p.snapshot,
                (SELECT document_no FROM budget_package_decisions d WHERE d.package_id = p.id AND d.level = 'AGM' AND d.decision = 'APPROVE') AS "documentNo"
         FROM budget_packages p WHERE p.year = $1 AND p.status = 'APPROVED' ORDER BY p.version`,
        [body.year],
      )).rows;
      if (!approved.length) throw new HttpError(409, 'NOT_APPROVED', `Năm ${body.year} chưa có gói trình được ĐHĐCĐ duyệt.`);
      const ids = approved.flatMap((a) => a.snapshot.map((x) => x.planId));
      const plans = (await c.query(
        "SELECT id FROM budget_plans WHERE year = $1 AND status = 'APPROVED' AND id = ANY($2) ORDER BY id FOR UPDATE",
        [body.year, ids],
      )).rows.map((r) => r.id);
      if (!plans.length) throw new HttpError(409, 'BAD_STATE', `Năm ${body.year} không còn phiếu nào chờ áp dụng.`);
      const latest = approved[approved.length - 1];
      const reference = `${latest.documentNo} (gói v${latest.version})`;
      const total = (await c.query('SELECT COALESCE(SUM(amount), 0) AS total FROM budget_lines WHERE plan_id = ANY($1)', [plans])).rows[0].total;
      const application = (await c.query(
        'INSERT INTO budget_applications (year, reference, plan_count, total, applied_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [body.year, reference, plans.length, total, user.id],
      )).rows[0].id;
      for (const id of plans) {
        await c.query("UPDATE budget_plans SET status = 'ACTIVE' WHERE id = $1", [id]);
        await c.query(
          `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
           SELECT id, 'APPROVE', amount, 'budget_plan', $3::text, 'Áp dụng chính thức', $2::int FROM budget_lines WHERE plan_id = $1::int`,
          [id, user.id, String(id)],
        );
        await audit(c, user.id, 'PLAN_APPLY', 'budget_plan', id, { status: 'APPROVED' }, { status: 'ACTIVE', application, reference });
      }
      // Còn Phòng ban chưa ban hành thì kỳ vẫn mở.
      await c.query(
        `UPDATE budget_cycles SET status = 'CLOSED' WHERE year = $1 AND NOT EXISTS (
           SELECT 1 FROM public_divisions d WHERE d.active AND d.budget_control
             AND NOT EXISTS (SELECT 1 FROM budget_plans p WHERE p.year = $1 AND p.division = d.code AND p.status = 'ACTIVE'))`,
        [body.year],
      );
      await announce(c, `Ngân sách năm ${body.year} đã áp dụng`, `${plans.length} phiếu đã vào Budget Control. Văn bản: ${reference}`, user.id);
      const applied = (await c.query('SELECT DISTINCT division FROM budget_plans WHERE id = ANY($1)', [plans])).rows.map((r) => r.division);
      await mail(c, await leadersOf(c, applied), {
        subject: `Ngân sách năm ${body.year} đã ban hành`, body: `Đã áp dụng vào Budget Control. Văn bản: ${reference}.`, path: '/plans',
      });
      return plans.length;
    });
    res.json({ count });
  }),
);

// FAD điều chỉnh số để cân đối, bắt buộc ghi chú và giữ phiên bản cũ. Không tính là người lập.
plansRouter.post(
  '/:id/fad-adjust',
  requirePermission('budget_plan.apply', 'budget_plan.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const body = z.object({
      note: z.string().trim().min(1, 'Cần ghi chú lý do điều chỉnh.').max(1000),
      revision: z.number().int(),
      lines: z.array(lineSchema).min(1),
    }).parse(req.body);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertWriteDivision(user, plan.division);
      await assertYearOpen(c, plan.year, user);
      const step = plan.status === 'PENDING' ? plan.flow[plan.step_index] : null;
      const atStep = adjustStep(step);
      if (plan.status !== 'APPROVED' && !atStep) {
        throw new HttpError(409, 'BAD_STATE', 'Chỉ điều chỉnh được phiếu đang ở bước cho phép chỉnh số, hoặc đã duyệt mà chưa áp dụng.');
      }
      // Không có quyền áp dụng ngân sách thì phải chính là người đang xử lý bước được chỉnh số.
      if (!can(user, 'budget_plan.apply')
        && (!atStep || blockReason(plan.flow, plan.step_index, user, { creatorIds: await creatorsOf(c, plan), division: plan.division, type: 'budget_plan' }))) {
        throw new HttpError(403, 'FORBIDDEN_ROLE', 'Bạn không được chỉnh số của phiếu này.');
      }
      if (body.revision !== plan.revision) throw new HttpError(409, 'STALE', 'Phiếu vừa được người khác sửa. Tải lại trang rồi nhập lại phần thay đổi.');
      await assertNotPackaged(c, id);
      const before = await loadLines(c, id);
      await assertLines(c, plan.division, body.lines);
      await snapshotPlan(c, id, user.id, `FAD điều chỉnh: ${body.note}`);
      await c.query('DELETE FROM budget_lines WHERE plan_id = $1', [id]);
      await insertLines(c, id, body.lines);
      await c.query('UPDATE budget_plans SET revision = revision + 1 WHERE id = $1', [id]);
      await rebaseline(c, plan, await loadLines(c, id));
      await recordPlanChanges(c, plan, before, await loadLines(c, id), { user, reason: body.note });
      await record(c, { type: 'budget_plan', id, step: 'FAD_BUDGET', actorId: user.id, decision: 'ADJUST', comment: body.note });
      await audit(c, user.id, 'PLAN_FAD_ADJUST', 'budget_plan', id, { lines: before }, { note: body.note, lines: await loadLines(c, id) });
      await announce(c, `FAD điều chỉnh ngân sách ${plan.division} năm ${plan.year}`, body.note, user.id);
      await notifyAdjusted(c, id, body.note);
    });
    res.json({ ok: true });
  }),
);

// Mở lại phiếu đã duyệt khi cấp trên (ngoài hệ thống) yêu cầu điều chỉnh.
plansRouter.post(
  '/:id/reopen',
  requirePermission('budget_plan.apply'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Cần nhập lý do điều chỉnh.').max(1000) }).parse(req.body);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertWriteDivision(user, plan.division);
      await assertYearOpen(c, plan.year, user);
      if (plan.status !== 'APPROVED') throw new HttpError(409, 'BAD_STATE', 'Chỉ mở điều chỉnh phiếu đã duyệt, chưa áp dụng.');
      await assertNotPackaged(c, id);
      await snapshotPlan(c, id, user.id, reason);
      await c.query("UPDATE budget_plans SET status = 'RETURNED', approved_at = NULL WHERE id = $1", [id]);
      await record(c, { type: 'budget_plan', id, step: 'FAD_BUDGET', actorId: user.id, decision: 'RETURN', comment: reason });
      await audit(c, user.id, 'PLAN_REOPEN', 'budget_plan', id, { status: 'APPROVED' }, { status: 'RETURNED', reason });
    });
    res.json({ ok: true });
  }),
);

// Tệp tổng hợp của Phòng ban, cùng nội dung với tệp gửi kèm thư phát hành.
plansRouter.get(
  '/:id/worksheet',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const plan = await loadPlan(pool, id);
    if (!isNamed(plan.flow, req.user)) assertViewDivision(req.user, plan.division);
    const limit = viewRestrictionOf(await assignmentsOf(pool, id), req.user, isNamed(plan.flow, req.user));
    const file = await worksheetOf(pool, plan, limit);
    if (!file) throw new HttpError(404, 'NO_CYCLE', 'Năm của phiếu chưa mở kỳ ngân sách nên chưa có tệp tổng hợp.');
    res.json({
      name: file.name,
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      contentBase64: file.data.toString('base64'),
    });
  }),
);

plansRouter.get(
  '/:id',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const plan = await loadPlan(pool, id);
    if (!isNamed(plan.flow, user)) assertViewDivision(user, plan.division);
    const lines = await loadLines(pool, id);
    const approvals = await history(pool, 'budget_plan', id);
    const editors = await editorIds(pool, id);
    const creatorIds = await creatorsOf(pool, plan);
    const assignments = await assignmentsOf(pool, id);
    const locked = await cycleLocked(pool, plan.year);
    const canEditLocked = locked && can(user, 'budget_locked.edit');
    const mine = canEditLocked ? null : restrictionOf(assignments, user);
    const code = plan.status === 'PENDING'
      ? blockReason(plan.flow, plan.step_index, user, {
        creatorIds, division: plan.division, type: 'budget_plan',
      })
      : 'BAD_STATE';
    const limit = viewRestrictionOf(assignments, user, isNamed(plan.flow, user));
    const seen = (l) => !limit || inScope(limit, l);
    const shown = lines.filter(seen);
    const reference = await referenceOf(pool, plan);
    const pack = reference && (await pool.query(
      `SELECT status, level FROM budget_packages
       WHERE year = $1 AND snapshot @> jsonb_build_array(jsonb_build_object('planId', $2::int)) ORDER BY version DESC LIMIT 1`,
      [plan.year, id],
    )).rows[0];
    let versions = (await pool.query(
      `SELECT v.version, v.reason, v.lines, v.total::float8 AS total, v.created_at AS "createdAt", u.full_name AS "createdBy"
       FROM budget_plan_versions v JOIN public_users u ON u.id = v.created_by WHERE v.plan_id = $1 ORDER BY v.version DESC`,
      [id],
    )).rows;
    // Phiên bản cũ cũng gom theo Main Item hiện tại của mã.
    const current = await currentMainItem();
    versions = versions.map((v) => ({ ...v, lines: v.lines.map(current) }));
    if (limit) {
      versions = versions.map((v) => {
        const own = v.lines.filter((l) => inScope(limit, l));
        return { ...v, lines: own, total: own.reduce((sum, l) => sum + l.amount, 0) };
      });
    }
    const creator = (await pool.query('SELECT full_name AS "fullName" FROM public_users WHERE id = $1', [plan.created_by])).rows[0];
    res.json({
      ...planDto(plan), versions, lines: shown, approvals, editorIds: editors,
      // Đang chỉ xem phần được giao.
      scoped: Boolean(limit),
      locked,
      canEditLocked,
      stage: reference ? stageOf({ status: plan.status, fadDraft: plan.fad_draft, pack }) : null,
      createdByName: creator ? creator.fullName.replace(/\s*\(.*\)$/, '') : null,
      assignments,
      // null: được sửa cả phiếu; ngược lại là danh sách việc của chính người xem.
      myAssignments: mine,
      comparison: await comparison(pool, plan, shown, limit ? (l) => inScope(limit, l) : undefined),
      reference: reference && limit ? { ...reference, rows: reference.rows.filter(seen) } : reference,
      canDecide: !code,
      failActions: code ? [] : ['RETURN', 'REJECT'].filter((d) => failAllowed(plan.flow[plan.step_index], d)),
      blockedMessage: plan.status === 'PENDING' && code ? MESSAGES[code] : null,
      external: plan.status === 'PENDING'
        ? await externalInfo(pool, plan.flow, plan.step_index, user, { creatorIds, division: plan.division })
        : null,
      ...(await signingInfo(plan, user)),
      ...(limit ? { signedFiles: [] } : {}),
    });
  }),
);

// Trả về hàm thay Main Item đã chụp trong dòng bằng Main Item hiện tại của mã.
async function currentMainItem() {
  const levels = new Map((await pool.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
  return (line) => (levels.has(line.costCode) ? { ...line, budgetLevel: levels.get(line.costCode) } : line);
}

// Giá trị cũ, mới của từng dòng. Người được giao chỉ thấy phần mình.
plansRouter.get(
  '/:id/line-history',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const plan = await loadPlan(pool, id);
    if (!isNamed(plan.flow, user)) assertViewDivision(user, plan.division);
    await assertVisible(pool, user, id);
    const actions = ['PLAN_UPDATE', 'PLAN_FAD_ADJUST', 'PLAN_IMPORT', ...(seesDrafts(user) ? ['PLAN_DRAFT_UPDATE'] : [])];
    const current = await currentMainItem();
    const entries = (await entriesOf(pool, 'budget_plan', id, actions)).map((e) => ({
      ...e,
      before: e.before?.lines ? { ...e.before, lines: e.before.lines.map(current) } : e.before,
      after: e.after?.lines ? { ...e.after, lines: e.after.lines.map(current) } : e.after,
    }));
    const history = lineHistory(entries, viewRestrictionOf(await assignmentsOf(pool, id), user, isNamed(plan.flow, user)));
    const names = new Map((await pool.query(
      'SELECT id, full_name FROM public_users WHERE id = ANY($1)', [[...new Set(history.map((e) => e.actorId))]],
    )).rows.map((u) => [u.id, u.full_name.replace(/\s*\(.*\)$/, '')]));
    res.json(history.map(({ actorId, ...e }) => ({ ...e, actorName: names.get(actorId) || null })));
  }),
);

// Cấu hình luồng có thể giới hạn vai trò được gửi duyệt; trả về lý do chặn hoặc null.
async function submitBlock(c, options, user) {
  const named = personError(options.prepareUserId, namedIds(user), 'Phòng ban nộp');
  if (named) return named.message;
  if (!options.creatorRole || user.roles.includes(options.creatorRole)) return null;
  const role = (await rolesWithPermission(c, 'budget_plan.edit')).find((r) => r.code === options.creatorRole);
  return `Luồng này chỉ cho vai trò ${role?.name || options.creatorRole} gửi duyệt.`;
}

// Lưu đồ xử lý. Phiếu chưa gửi thì dựng quy trình dự kiến theo cấu hình hiện tại.
plansRouter.get(
  '/:id/route',
  requirePermission('budget_plan.view'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const plan = await loadPlan(pool, id);
    if (!isNamed(plan.flow, req.user)) assertViewDivision(req.user, plan.division);
    const creatorIds = await creatorsOf(pool, plan);
    const preview = ['DRAFT', 'RETURNED'].includes(plan.status);
    let flow = plan.flow;
    let problem = null;
    let options = planOptions(plan.options);
    let submitBlocked = null;
    if (preview) {
      const lines = await loadLines(pool, id);
      const context = await flowContext(pool, {
        division: plan.division, amount: lines.reduce((sum, l) => sum + l.amount, 0), lines, creatorIds,
      });
      options = await getPlanOptions(pool, context);
      submitBlocked = await submitBlock(pool, options, req.user);
      try {
        flow = await startFlow(pool, 'budget_plan', context);
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        flow = [];
        problem = e.message;
      }
    }
    const steps = await describeFlow(pool, flow, {
      status: preview ? 'DRAFT' : plan.status, stepIndex: preview ? 0 : plan.step_index,
      division: plan.division, creatorIds, user: req.user, type: 'budget_plan',
    });
    const signers = options.approval === 'SYSTEM' ? null : await signerInfo(pool, plan, options);
    res.json({ preview, problem, submitBlocked, options, signers, status: plan.status, steps });
  }),
);

// Người được giao việc chỉ thay được dòng trong phần mình; dòng khác giữ nguyên.
async function saveScoped(c, plan, mine, lines) {
  const open = mine.filter((x) => !x.submittedAt);
  if (!mine.length) throw new HttpError(403, 'OUT_OF_SCOPE', 'Bạn chưa được giao phần nào của phiếu này.');
  if (!open.length) throw new HttpError(409, 'SUBMITTED', 'Bạn đã nộp phần của mình, không sửa được cho đến khi bị trả lại.');
  const levels = new Map((await c.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
  const outside = lines.findIndex((l) => !inScope(open, { costCode: l.costCode, budgetLevel: levels.get(l.costCode) }));
  if (outside >= 0) {
    throw new HttpError(403, 'OUT_OF_SCOPE', `Dòng ${outside + 1}: mã chi phí ${lines[outside].costCode} không thuộc phần bạn được giao.`);
  }
  await assertLines(c, plan.division, lines);
  const replaced = (await loadLines(c, plan.id)).filter((l) => inScope(open, l)).map((l) => l.id);
  await c.query('DELETE FROM budget_lines WHERE id = ANY($1)', [replaced]);
  await insertLines(c, plan.id, lines);
}

plansRouter.put(
  '/:id',
  requirePermission('budget_plan.edit', 'budget_locked.edit'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const body = planSchema.omit({ year: true, division: true })
      .extend({
        lines: z.array(lineSchema), revision: z.number().int().optional(), reason: z.string().trim().max(1000).nullish(),
        removedNotes: z.record(z.string().max(2000)).optional(),
        // Lý do khi sửa số người khác nhập: chung cho lần lưu, hoặc riêng từng dòng.
        changeReason: z.string().trim().max(1000).nullish(),
        reasons: z.array(z.object({
          costCode: z.string().max(30), expenseType: z.string().max(10).nullish(), item: z.string().max(100).nullish(),
          reason: z.string().trim().max(1000),
        })).max(2000).optional(),
      })
      .parse(req.body);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      const locked = await assertYearOpen(c, plan.year, user);
      // Người chỉ có quyền sửa sau khóa (ADMIN) không lập được phiếu của năm còn mở.
      if (!locked && !can(user, 'budget_plan.edit')) throw new HttpError(403, 'FORBIDDEN_ROLE', 'Bạn chỉ sửa được phiếu của kỳ đã khóa.');
      if (locked) {
        if (!body.reason) throw new HttpError(400, 'REASON_REQUIRED', 'Kỳ đã khóa, cần nhập lý do sửa.');
        await assertVisible(c, user, plan.id);
      } else {
        assertWriteDivision(user, plan.division);
      }
      if (!EDITABLE.includes(plan.status)) {
        throw new HttpError(409, 'LOCKED', 'Phiếu đã gửi duyệt hoặc đang hiệu lực, không thể sửa.');
      }
      if (plan.fad_draft && await awaitingPublish(c, plan)) {
        throw new HttpError(409, 'PENDING_PUBLISH', 'Phiếu đang chờ duyệt phát hành. Rút lại hoặc trả lại yêu cầu ở màn Kỳ ngân sách rồi mới sửa.');
      }
      if (plan.fad_draft && (await c.query('SELECT 1 FROM budget_forecasts WHERE year = $1 AND division = $2', [plan.year, plan.division])).rowCount) {
        throw new HttpError(409, 'USE_FORECAST', 'Phiếu nháp này lấy số từ forecast. Sửa ở màn Kỳ ngân sách, mục Forecast.');
      }
      const before = await loadLines(c, id);
      const mine = locked ? null : restrictionOf(await assignmentsOf(c, id), user);
      let notes = {};
      if (locked) await snapshotPlan(c, id, user.id, `Sửa sau khi khóa kỳ: ${body.reason}`);
      if (mine) {
        await saveScoped(c, plan, mine, body.lines);
      } else {
        if (body.revision !== undefined && body.revision !== plan.revision) {
          throw new HttpError(409, 'STALE', 'Phiếu vừa được người khác sửa. Tải lại trang rồi nhập lại phần thay đổi.');
        }
        if (!body.lines.length) throw new HttpError(400, 'NO_LINES', 'Phiếu cần ít nhất một dòng dự toán.');
        await assertLines(c, plan.division, body.lines);
        await c.query('DELETE FROM budget_lines WHERE plan_id = $1', [id]);
        await insertLines(c, id, body.lines);
        await c.query('UPDATE budget_plans SET note = $2 WHERE id = $1', [id, body.note || null]);
      }
      // Người được giao chỉ ghi được lý do cho mã trong phần mình.
      if (body.removedNotes) {
        const levels = new Map((await c.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
        const own = Object.entries(body.removedNotes).filter(([costCode]) => !mine || inScope(mine, { costCode, budgetLevel: levels.get(costCode) }));
        notes = Object.fromEntries(own);
        await c.query('UPDATE budget_plans SET removed_notes = removed_notes || $2::jsonb WHERE id = $1', [id, JSON.stringify(notes)]);
      }
      // Thiếu lý do thì cả lần lưu bị hủy cùng giao dịch.
      await recordPlanChanges(c, plan, before, await loadLines(c, id), {
        user, reasons: body.reasons || [], removedNotes: notes, reason: locked ? body.reason : body.changeReason,
      });
      await c.query('UPDATE budget_plans SET revision = revision + 1 WHERE id = $1', [id]);
      // Sửa bản nháp của FAD không tính là lập phiếu, để FAD còn rà soát được.
      await audit(c, user.id, plan.fad_draft ? 'PLAN_DRAFT_UPDATE' : 'PLAN_UPDATE', 'budget_plan', id, { lines: before }, { note: body.note, lines: await loadLines(c, id), ...(body.removedNotes ? { removedNotes: body.removedNotes } : {}), ...(locked ? { lockedReason: body.reason } : {}) });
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
      await assertYearOpen(c, plan.year, user);
      if (!['DRAFT', 'RETURNED'].includes(plan.status)) {
        throw new HttpError(409, 'LOCKED', 'Chỉ xóa được phiếu nháp hoặc bị trả lại.');
      }
      if (plan.from_cycle) {
        throw new HttpError(409, 'FROM_CYCLE', 'Phiếu phát hành từ kỳ ngân sách, không xóa được. Cần bỏ hẳn thì nhờ ADMIN hủy hồ sơ.');
      }
      if (restrictionOf(await assignmentsOf(c, id), user)) throw new HttpError(403, 'OUT_OF_SCOPE', 'Phiếu đã giao việc, chỉ người giao việc xóa được.');
      if ((await c.query('SELECT 1 FROM budget_attachments WHERE plan_id = $1 LIMIT 1', [id])).rowCount) {
        throw new HttpError(409, 'HAS_HISTORY', 'Phiếu đã có tệp đính kèm, không xóa được. Nhờ ADMIN hủy hồ sơ.');
      }
      if ((await c.query('SELECT 1 FROM budget_plan_versions WHERE plan_id = $1 LIMIT 1', [id])).rowCount) {
        throw new HttpError(409, 'HAS_HISTORY', 'Phiếu đã có lịch sử phiên bản, không xóa được. Nhờ ADMIN hủy hồ sơ.');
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
      if (plan.fad_draft) throw new HttpError(409, 'NOT_PUBLISHED', 'Phiếu còn là bản nháp của FAD. Phát hành ở màn Kỳ ngân sách trước.');
      assertWriteDivision(user, plan.division);
      await assertYearOpen(c, plan.year, user);
      if (!['DRAFT', 'RETURNED'].includes(plan.status)) {
        throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái có thể gửi duyệt.');
      }
      const lines = await loadLines(c, id);
      if (!lines.length) throw new HttpError(400, 'NO_LINES', 'Phiếu chưa có dòng dự toán.');
      await assertLines(c, plan.division, lines);
      if (restrictionOf(await assignmentsOf(c, id), user)) {
        throw new HttpError(403, 'OUT_OF_SCOPE', 'Bạn chỉ nộp được phần mình được giao. GĐNV/TPNV gửi duyệt cả phiếu.');
      }
      await assertNotes(c, plan, lines);
      const context = await flowContext(c, {
        division: plan.division,
        amount: lines.reduce((sum, l) => sum + l.amount, 0),
        lines,
        creatorIds: [user.id, ...(await creatorsOf(c, plan))],
      });
      const options = await getPlanOptions(c, context);
      const blocked = await submitBlock(c, options, user);
      if (blocked) throw new HttpError(403, 'FORBIDDEN_ROLE', blocked);
      const flow = await startFlow(c, 'budget_plan', context);
      await c.query(
        `UPDATE budget_plans SET status = 'PENDING', flow = $2, step_index = 0, submitted_at = now(), signed_round = signed_round + 1,
           signed_by = NULL, signed_date = NULL, document_no = NULL, confirmed_by = NULL, options = $3 WHERE id = $1`,
        [id, JSON.stringify(flow), JSON.stringify(options)],
      );
      await audit(c, user.id, 'PLAN_SUBMIT', 'budget_plan', id, { status: plan.status }, { status: 'PENDING', flow });
      await notifyPlan(c, id);
    });
    res.json({ ok: true });
  }),
);

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
  comment: z.string().max(1000).nullish(),
  // Chỉ dùng khi trả lại: vị trí bước trước trong luồng; bỏ trống là trả về người lập.
  returnTo: z.number().int().min(0).nullish(),
});

plansRouter.post(
  '/:id/decision',
  requirePermission('budget_plan.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const body = decisionSchema.parse(req.body);
    if (body.decision !== 'APPROVE' && !(body.comment && body.comment.trim())) {
      throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi trả lại hoặc từ chối.');
    }
    const status = await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      if (plan.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ duyệt.');
      const creatorIds = await creatorsOf(c, plan);
      const amount = body.decision === 'APPROVE' ? (await loadLines(c, id)).reduce((sum, l) => sum + l.amount, 0) : undefined;
      const onBehalfOf = assertCanDecide(plan.flow, plan.step_index, user, {
        creatorIds, division: plan.division, type: 'budget_plan', amount,
      });
      const step = plan.flow[plan.step_index].role;
      if (body.decision !== 'APPROVE' && !failAllowed(plan.flow[plan.step_index], body.decision)) {
        throw new HttpError(409, 'NOT_ALLOWED', body.decision === 'REJECT' ? 'Bước này không cho từ chối, chỉ trả lại.' : 'Bước này không cho trả lại, chỉ từ chối.');
      }
      const chosen = body.returnTo ?? null;
      if (chosen !== null && (body.decision !== 'RETURN' || chosen >= plan.step_index)) {
        throw new HttpError(400, 'BAD_RETURN_STEP', 'Chỉ trả về được một bước trước bước hiện tại.');
      }
      const target = body.decision === 'RETURN' ? returnTarget(plan.flow, plan.step_index, chosen) : null;
      const sentBack = target !== null;
      const moved = advance(plan.flow, plan.step_index, user.id, onBehalfOf);
      let next = body.decision === 'REJECT' ? 'REJECTED' : 'RETURNED';
      // Hết bước rà soát: chờ bản ký, hoặc đã duyệt xong nếu luồng phê duyệt trên hệ thống.
      const final = planOptions(plan.options).approval === 'SYSTEM' ? 'APPROVED' : 'CHO_KY';
      if (body.decision === 'APPROVE') next = moved.done ? final : 'PENDING';
      if (sentBack) next = 'PENDING';

      await record(c, {
        type: 'budget_plan', id, step, actorId: user.id, decision: body.decision,
        comment: body.comment || null, onBehalfOf, kind: plan.flow[plan.step_index].kind || null,
      });

      if (sentBack) {
        await c.query('UPDATE budget_plans SET flow = $2, step_index = $3 WHERE id = $1', [
          id, JSON.stringify(sendBack(plan.flow, target)), target,
        ]);
      } else if (next === final) {
        await c.query(
          `UPDATE budget_plans SET status = $2, flow = $3, step_index = $4,
             approved_at = CASE WHEN $2 = 'APPROVED' THEN now() ELSE approved_at END WHERE id = $1`,
          [id, next, JSON.stringify(moved.flow), moved.stepIndex],
        );
      } else if (next === 'PENDING') {
        await c.query('UPDATE budget_plans SET flow = $2, step_index = $3 WHERE id = $1', [
          id, JSON.stringify(moved.flow), moved.stepIndex,
        ]);
      } else {
        await snapshotPlan(c, id, user.id, body.comment.trim());
        await c.query('UPDATE budget_plans SET status = $2 WHERE id = $1', [id, next]);
        // Trả lại thì chuyên viên sửa được phần mình.
        await c.query('UPDATE budget_assignments SET submitted_at = NULL WHERE plan_id = $1', [id]);
      }
      await audit(c, user.id, `PLAN_${body.decision}`, 'budget_plan', id, { status: plan.status }, { status: next, step, onBehalfOf, ...(sentBack ? { returnTo: plan.flow[target].role } : {}) });
      await notifyPlan(c, id, body.comment?.trim(), sentBack);
      return next;
    });
    res.json({ status });
  }),
);

const importSchema = z.object({
  dryRun: z.boolean(),
  rows: z
    .array(
      lineSchema.extend({
        year: z.number().int().min(2000).max(2100),
        division: z.string().min(1),
        costCode: z.string().regex(CODE_PATTERN, 'Mã chi phí không hợp lệ.'),
        costCenter: z.string().regex(CODE_PATTERN, 'Cost Center không hợp lệ.'),
        costName: z.string().trim().max(200).nullish(),
        budgetLevel: z.string().trim().max(200).nullish(),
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
    const manage = can(user, 'catalog.manage');
    const result = await tx(async (c) => {
      for (const year of new Set(body.rows.map((r) => r.year))) await assertYearOpen(c, year, user);
      const codes = await activeCodes(c);
      const rates = await activeRates(c);
      // Mã ngừng dùng vẫn nằm trong Danh mục nên không được tạo lại.
      const missing = missingCodes(body.rows, await knownCodes(c));
      if (manage) {
        for (const x of missing.costCodes) {
          codes.costCodes.add(x.code);
          codes.expenseTypes.set(x.code, x.expenseType);
          for (const row of body.rows) if (row.costCode === x.code) codes.allowed.get(row.division)?.add(x.code);
        }
        for (const code of missing.costCenters) codes.costCenters.add(code);
      }
      const errors = [];
      const groups = new Map();
      const seen = new Map();
      body.rows.forEach((row, i) => {
        const messages = codeErrors(codes, row.division, row);
        if (!user.writeAll && !user.divisions.includes(row.division)) messages.push(`Bạn không có quyền ghi Phòng ban ${row.division}`);
        const priced = priceLine(rates, row);
        if (!priced) messages.push(`Loại tiền ${row.currency} không có hoặc đã ngừng dùng`);
        else if (!hasValue(priceLine(rates, row.months ? { ...row, amount: sumMonths(row.months) } : row))) messages.push(NO_VALUE);
        if (row.months && Math.abs(sumMonths(row.months) - row.amount) > 0.01) messages.push('Số tiền không bằng tổng 12 tháng');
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
        const existing = await planInSlot(c, g.year, g.division);
        const slot = planSlot(existing);
        if (slot === 'replace') g.replaces = existing.id;
        else if (slot === 'taken') {
          errors.push({ row: null, message: `Phòng ban ${g.division} đã có phiếu năm ${g.year} (phiếu #${existing.id})` });
        }
      }
      const plans = [...groups.values()].map((g) => ({
        year: g.year, division: g.division, lineCount: g.lines.length, total: g.total, replaces: g.replaces,
      }));
      const newCodes = { costCodes: missing.costCodes.map((x) => x.code), costCenters: missing.costCenters };
      if (errors.length || body.dryRun) return { errors, plans, newCodes, created: false };

      if (manage) {
        await createCodes(c, user.id, missing);
        for (const row of body.rows) {
          if (row.budgetLevel) await fillBudgetLevel(c, row.costCode, row.budgetLevel, user.id);
        }
      }
      for (const [i, g] of [...groups.values()].entries()) {
        const replaced = await freeSlot(c, g.year, g.division, user.id);
        const r = await c.query(
          'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
          [g.year, g.division, 'Nạp từ file', user.id],
        );
        plans[i].id = r.rows[0].id;
        await insertLines(c, plans[i].id, g.lines);
        await recordCreated(c, { id: plans[i].id, year: g.year, division: g.division }, replaced, user);
        await audit(c, user.id, 'PLAN_IMPORT', 'budget_plan', plans[i].id, null, { lines: g.lines });
      }
      return { errors, plans, newCodes, created: true };
    });
    res.json(result);
  }),
);

registerExternal(plansRouter);
registerAssignments(plansRouter);
registerSigning(plansRouter, { loadPlan, snapshot: snapshotPlan });

module.exports = { plansRouter };
