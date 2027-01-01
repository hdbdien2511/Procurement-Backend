// Cấp phê duyệt ký ngoài hệ thống: một người ghi nhận kèm bằng chứng, người thứ hai xác nhận.
const { notifyPlan } = require('./notify');
const { creatorsOf, loadPlan } = require('./repo');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertViewDivision, requirePermission } = require('../identity/index');
const { MESSAGES, confirmExternal, externalBlock, externalNote, planOptions, record, setExternal } = require('../workflow/index');
const { tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { assertFresh } = require('../../shared/stale');
const { prepare } = require('../../shared/upload');
const { isIsoDate } = require('../../shared/dates');
const { files, saveFiles } = require('./signing');

const recordSchema = z.object({
  revision: z.number().int(),
  files,
  signer: z.string().trim().min(1, 'Cần nhập người ký.').max(200),
  signedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD.').refine(isIsoDate, 'Ngày không tồn tại.'),
  documentNo: z.string().trim().max(100).nullish(),
  reason: z.string().trim().min(10, 'Cần ghi lý do tối thiểu 10 ký tự.').max(1000),
});
const decisionSchema = z.object({ revision: z.number().int(), decision: z.enum(['CONFIRM', 'REJECT']), reason: z.string().trim().max(1000).nullish() });

function registerExternal(router) {
  async function open(c, user, id, phase, revision) {
    const plan = await loadPlan(c, id, true);
    assertViewDivision(user, plan.division);
    assertFresh(revision, plan.revision);
    if (plan.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ duyệt.');
    const creatorIds = await creatorsOf(c, plan);
    const code = externalBlock(plan.flow, plan.step_index, user, { creatorIds, division: plan.division, phase });
    if (code) throw new HttpError(code.startsWith('FORBIDDEN') || ['SELF_APPROVAL', 'SAME_PERSON'].includes(code) ? 403 : 409, code, MESSAGES[code]);
    return plan;
  }
  const save = (c, plan, flow) => c.query('UPDATE budget_plans SET flow = $2, revision = revision + 1 WHERE id = $1', [plan.id, JSON.stringify(flow)]);

  router.post('/:id/external', requirePermission('budget_plan.approve'), h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const body = recordSchema.parse(req.body);
    if (new Date(`${body.signedDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày ký không được ở tương lai.');
    const prepared = await prepare(body.files);
    await tx(async (c) => {
      const plan = await open(c, user, id, 'record', body.revision);
      const external = {
        signer: body.signer, signedDate: body.signedDate, documentNo: body.documentNo || null, reason: body.reason,
        files: await saveFiles(c, plan, prepared, user.id), recordedBy: user.id, recordedAt: new Date().toISOString(),
      };
      await save(c, plan, setExternal(plan.flow, plan.step_index, external));
      const step = plan.flow[plan.step_index];
      await record(c, { type: 'budget_plan', id, step: step.role, actorId: user.id, decision: 'EXTERNAL_RECORD', comment: externalNote(external), kind: step.kind });
      await audit(c, user.id, 'PLAN_EXTERNAL_RECORD', 'budget_plan', id, null, external);
    });
    res.status(201).json({ ok: true });
  }));

  router.post('/:id/external/decision', requirePermission('budget_plan.approve'), h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().positive().parse(req.params.id);
    const body = decisionSchema.parse(req.body);
    const confirming = body.decision === 'CONFIRM';
    if (!confirming && (body.reason || '').length < 10) throw new HttpError(400, 'REASON_REQUIRED', 'Cần ghi lý do tối thiểu 10 ký tự.');
    const status = await tx(async (c) => {
      const plan = await open(c, user, id, 'confirm', body.revision);
      const step = plan.flow[plan.step_index];
      let next = 'PENDING';
      if (confirming) {
        const moved = confirmExternal(plan.flow, plan.step_index, user.id);
        if (moved.done) next = planOptions(plan.options).approval === 'SYSTEM' ? 'APPROVED' : 'CHO_KY';
        await c.query(
          `UPDATE budget_plans SET status = $2, flow = $3, step_index = $4, revision = revision + 1,
             approved_at = CASE WHEN $2 = 'APPROVED' THEN now() ELSE approved_at END WHERE id = $1`,
          [id, next, JSON.stringify(moved.flow), moved.stepIndex],
        );
      } else {
        await save(c, plan, setExternal(plan.flow, plan.step_index, null));
      }
      await record(c, {
        type: 'budget_plan', id, step: step.role, actorId: user.id, decision: confirming ? 'EXTERNAL_CONFIRM' : 'EXTERNAL_REJECT',
        comment: [confirming ? externalNote(step.external) : null, body.reason].filter(Boolean).join('\n') || null, kind: step.kind,
      });
      await audit(c, user.id, `PLAN_EXTERNAL_${body.decision}`, 'budget_plan', id, step.external, { status: next });
      if (confirming) await notifyPlan(c, id);
      return next;
    });
    res.json({ status });
  }));
}

module.exports = { registerExternal };
