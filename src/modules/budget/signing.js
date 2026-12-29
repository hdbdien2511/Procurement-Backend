// Phê duyệt phiếu ngân sách bằng bản ký: rà soát xong thì đính bản đã ký, FAD kiểm tra và xác nhận.
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertViewDivision, assertWriteDivision, can, requirePermission } = require('../identity/index');
const { planOptions, record } = require('../workflow/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { getObject, putObject } = require('../../shared/storage');
const { prepare } = require('../../shared/upload');

const idOf = (value) => z.coerce.number().int().positive().parse(value);
const files = z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1) })).min(1).max(20);
const decision = z.object({
  decision: z.enum(['APPROVE', 'RETURN']),
  signer: z.string().trim().max(200).nullish(),
  signedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD.').nullish(),
  documentNo: z.string().trim().max(100).nullish(),
  reason: z.string().trim().max(1000).nullish(),
});

const reviewed = (plan, userId) => (plan.flow || []).some((s) => s.actorId === userId || s.onBehalfOf === userId);

// Luồng có thể chỉ định vai trò xác nhận bản ký.
const mayConfirm = (plan, user) => {
  const { confirmRole } = planOptions(plan.options);
  return !confirmRole || user.roles.includes(confirmRole);
};

async function signedFiles(c, plan) {
  const r = await c.query(
    `SELECT f.id, f.name, f.size, f.created_at AS "createdAt", u.full_name AS "uploadedByName"
     FROM budget_signed_files f JOIN public_users u ON u.id = f.uploaded_by
     WHERE f.plan_id = $1 AND f.round = $2 ORDER BY f.id`,
    [plan.id, plan.signed_round],
  );
  return r.rows;
}

// Phần bản ký trong chi tiết phiếu. Người lập hoặc sửa phiếu không tự xác nhận.
async function signingInfo(plan, user, editorIds) {
  const waiting = plan.status === 'CHO_KY';
  const approved = ['APPROVED', 'ACTIVE'].includes(plan.status);
  const own = [plan.created_by, ...editorIds].includes(user.id) || reviewed(plan, user.id);
  return {
    signedFiles: waiting || approved ? await signedFiles(pool, plan) : [],
    signing: approved && plan.signed_by
      ? { signer: plan.signed_by, signedDate: plan.signed_date_text, documentNo: plan.document_no }
      : null,
    canUploadSigned: waiting && (can(user, 'budget_plan.apply')
      || (can(user, 'budget_plan.edit') && (user.writeAll || user.divisions.includes(plan.division)))),
    canConfirmSigned: waiting && can(user, 'budget_plan.apply') && mayConfirm(plan, user) && !own,
  };
}

// deps lấy từ plans.js để không require vòng.
function registerSigning(router, { loadPlan, editorIds, snapshot }) {
  router.post('/:id/signed-files', requirePermission('budget_plan.edit', 'budget_plan.apply'), h(async (req, res) => {
    const user = req.user;
    const id = idOf(req.params.id);
    const prepared = await prepare(z.object({ files }).parse(req.body).files);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      if (can(user, 'budget_plan.apply')) assertViewDivision(user, plan.division);
      else assertWriteDivision(user, plan.division);
      if (plan.status !== 'CHO_KY') throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ ký.');
      for (const f of prepared) {
        const objectKey = randomUUID();
        await putObject(objectKey, f.data, f.mime);
        await c.query(
          `INSERT INTO budget_signed_files (plan_id, round, name, sha256, size, mime, object_key, scan_status, uploaded_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [id, plan.signed_round, f.name, f.sha256, f.size, f.mime, objectKey, f.scanStatus, user.id],
        );
      }
      await audit(c, user.id, 'PLAN_SIGNED_UPLOAD', 'budget_plan', id, null, { files: prepared.map((f) => ({ name: f.name, sha256: f.sha256 })) });
    });
    res.status(201).json({ ok: true });
  }));

  router.get('/:id/signed-files/:fileId', requirePermission('budget_plan.view'), h(async (req, res) => {
    const id = idOf(req.params.id);
    const plan = await loadPlan(pool, id);
    assertViewDivision(req.user, plan.division);
    const file = (await pool.query('SELECT name, mime, sha256, object_key FROM budget_signed_files WHERE id = $1 AND plan_id = $2',
      [idOf(req.params.fileId), id])).rows[0];
    if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
    const data = await getObject(file.object_key);
    await audit(pool, req.user.id, 'PLAN_SIGNED_DOWNLOAD', 'budget_plan', id, null, { sha256: file.sha256 });
    res.json({ name: file.name, mime: file.mime, contentBase64: data.toString('base64') });
  }));

  router.post('/:id/signing', requirePermission('budget_plan.apply'), h(async (req, res) => {
    const user = req.user;
    const id = idOf(req.params.id);
    const b = decision.parse(req.body);
    const status = await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertViewDivision(user, plan.division);
      if (plan.status !== 'CHO_KY') throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ ký.');
      if ([plan.created_by, ...(await editorIds(c, id))].includes(user.id)) {
        throw new HttpError(403, 'SELF_APPROVAL', 'Không được tự duyệt hồ sơ do chính mình lập hoặc sửa.');
      }
      if (reviewed(plan, user.id)) throw new HttpError(403, 'ALREADY_APPROVED', 'Bạn đã rà soát phiếu này nên không xác nhận bản ký.');
      if (!mayConfirm(plan, user)) throw new HttpError(403, 'FORBIDDEN_ROLE', 'Luồng này chỉ định vai trò khác xác nhận bản ký.');
      let next = 'APPROVED';
      let comment;
      if (b.decision === 'APPROVE') {
        if (!b.signer || !b.signedDate || !b.documentNo) {
          throw new HttpError(400, 'VALIDATION', 'Cần nhập người ký, ngày ký và số văn bản.');
        }
        if (new Date(`${b.signedDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày ký không được ở tương lai.');
        if (!(await signedFiles(c, plan)).length) throw new HttpError(409, 'NO_SIGNED_FILE', 'Chưa có bản đã ký.');
        comment = `Xác nhận bản ký số ${b.documentNo}, người ký: ${b.signer}.`;
        await c.query(
          `UPDATE budget_plans SET status = 'APPROVED', approved_at = now(), signed_by = $2, signed_date = $3, document_no = $4, confirmed_by = $5
           WHERE id = $1`,
          [id, b.signer, b.signedDate, b.documentNo, user.id],
        );
      } else {
        if (!b.reason || b.reason.length < 10) throw new HttpError(400, 'REASON_REQUIRED', 'Cần ghi lý do tối thiểu 10 ký tự.');
        next = 'RETURNED';
        comment = b.reason;
        await snapshot(c, id, user.id, comment);
        await c.query('UPDATE budget_plans SET status = $2 WHERE id = $1', [id, next]);
      }
      await record(c, { type: 'budget_plan', id, step: 'FAD_BUDGET_APPROVER', actorId: user.id, decision: b.decision, comment, kind: 'CONTROL' });
      await audit(c, user.id, `PLAN_SIGNING_${b.decision}`, 'budget_plan', id, { status: 'CHO_KY' }, { status: next });
      return next;
    });
    res.json({ status });
  }));
}

module.exports = { registerSigning, signingInfo };
