// Phê duyệt phiếu ngân sách bằng bản ký: rà soát xong, FAD đính bản đã ký là phiếu được duyệt, không cần ai xác nhận.
const { randomUUID } = require('crypto');
const { z } = require('zod');
const { actorsOf, audit } = require('../audit/index');
const { assertViewDivision, budgetSignerRoles, can, requirePermission, roleHolders } = require('../identity/index');
const { planOptions, record } = require('../workflow/index');
const { pool, tx } = require('../../shared/db');
const { assignmentsOf } = require('./repo');
const { viewRestrictionOf } = require('./scope');
const { h, HttpError } = require('../../shared/http');
const { assertFresh } = require('../../shared/stale');
const { getObject, putObject } = require('../../shared/storage');
const { prepare } = require('../../shared/upload');

const idOf = (value) => z.coerce.number().int().positive().parse(value);
const files = z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1) })).min(1).max(20);
const returned = z.object({
  revision: z.number().int(),
  decision: z.literal('RETURN'),
  reason: z.string().trim().min(10, 'Cần ghi lý do tối thiểu 10 ký tự.').max(1000),
});

// Người đính bản ký: FAD ngân sách (người áp dụng, hoặc vai trò lập được phiếu của mọi Phòng ban).
// Luồng có thể chỉ định đúng một vai trò.
function mayAttach(plan, user) {
  const { confirmRole } = planOptions(plan.options);
  if (confirmRole) return user.roles.includes(confirmRole);
  return can(user, 'budget_plan.apply')
    || user.roles.some((r) => (user.globalRoles || []).includes(r) && (user.rolePerms?.[r] || []).includes('budget_plan.edit'));
}

// Phiếu nháp do FAD nạp từ Excel: ngân sách đã duyệt ngoài hệ thống thì đính bản duyệt, không chạy lại luồng.
const isImportedDraft = async (c, plan) => plan.status === 'DRAFT'
  && (await actorsOf(c, 'budget_plan', plan.id, ['PLAN_IMPORT'])).length > 0;

// Ai đính được bản ký cho phiếu này, và ai đã đính.
async function signerInfo(c, plan, options) {
  const roles = options.confirmRole ? [options.confirmRole] : (await budgetSignerRoles(c)).map((r) => r.code);
  const ids = new Set();
  for (const role of roles) for (const id of await roleHolders(c, role, plan.division)) ids.add(id);
  const users = (await c.query('SELECT id, full_name AS "fullName" FROM public_users WHERE id = ANY($1)', [[...ids, plan.confirmed_by || 0]])).rows;
  return {
    people: users.filter((u) => ids.has(u.id)).map((u) => u.fullName).sort(),
    actorName: users.find((u) => u.id === plan.confirmed_by)?.fullName || null,
  };
}

function assertMayAttach(plan, user, imported = false) {
  assertViewDivision(user, plan.division);
  if (plan.status !== 'CHO_KY' && !imported) throw new HttpError(409, 'BAD_STATE', 'Phiếu không ở trạng thái chờ ký.');
  if (!mayAttach(plan, user)) throw new HttpError(403, 'FORBIDDEN_ROLE', 'Chỉ FAD phụ trách được xử lý bản ký của phiếu này.');
}

async function signedFiles(c, plan) {
  const r = await c.query(
    `SELECT f.id, f.name, f.size, f.created_at AS "createdAt", u.full_name AS "uploadedByName"
     FROM budget_signed_files f JOIN public_users u ON u.id = f.uploaded_by
     WHERE f.plan_id = $1 AND f.round = $2 ORDER BY f.id`,
    [plan.id, plan.signed_round],
  );
  return r.rows;
}

// Phần bản ký trong chi tiết phiếu.
async function signingInfo(plan, user) {
  const waiting = plan.status === 'CHO_KY';
  const approved = ['APPROVED', 'ACTIVE'].includes(plan.status);
  return {
    signedFiles: waiting || approved ? await signedFiles(pool, plan) : [],
    canUploadSigned: waiting && mayAttach(plan, user),
    canApproveImported: (await isImportedDraft(pool, plan)) && mayAttach(plan, user),
  };
}

// Lưu tệp vào vòng hiện tại của phiếu.
async function saveFiles(c, plan, prepared, userId) {
  const saved = [];
  for (const f of prepared) {
    const objectKey = randomUUID();
    await putObject(objectKey, f.data, f.mime);
    const r = await c.query(
      `INSERT INTO budget_signed_files (plan_id, round, name, sha256, size, mime, object_key, scan_status, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [plan.id, plan.signed_round, f.name, f.sha256, f.size, f.mime, objectKey, f.scanStatus, userId],
    );
    saved.push({ id: r.rows[0].id, name: f.name, sha256: f.sha256 });
  }
  return saved;
}

// deps lấy từ plans.js để không require vòng.
function registerSigning(router, { loadPlan, snapshot }) {
  router.post('/:id/signed-files', requirePermission('budget_plan.edit', 'budget_plan.apply'), h(async (req, res) => {
    const user = req.user;
    const id = idOf(req.params.id);
    const body = z.object({ files, revision: z.number().int() }).parse(req.body);
    const prepared = await prepare(body.files);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertFresh(body.revision, plan.revision);
      const imported = await isImportedDraft(c, plan);
      assertMayAttach(plan, user, imported);
      await saveFiles(c, plan, prepared, user.id);
      await c.query(
        `UPDATE budget_plans SET status = 'APPROVED', revision = revision + 1, approved_at = now(), confirmed_by = $2, flow = COALESCE(flow, '[]') WHERE id = $1`,
        [id, user.id],
      );
      await record(c, {
        type: 'budget_plan', id, step: 'FAD_BUDGET', actorId: user.id, decision: 'APPROVE',
        comment: `${imported ? 'Nạp ngân sách đã duyệt. ' : ''}Đính kèm bản đã ký: ${prepared.map((f) => f.name).join(', ')}`, kind: 'CONTROL',
      });
      await audit(c, user.id, 'PLAN_SIGNED_UPLOAD', 'budget_plan', id, { status: plan.status },
        { status: 'APPROVED', files: prepared.map((f) => ({ name: f.name, sha256: f.sha256 })) });
    });
    res.status(201).json({ ok: true });
  }));

  router.get('/:id/signed-files/:fileId', requirePermission('budget_plan.view'), h(async (req, res) => {
    const id = idOf(req.params.id);
    const plan = await loadPlan(pool, id);
    assertViewDivision(req.user, plan.division);
    // Bản ký là toàn bộ phiếu: người chỉ được giao một phần không tải được.
    if (viewRestrictionOf(await assignmentsOf(pool, id), req.user)) {
      throw new HttpError(403, 'OUT_OF_SCOPE', 'Bạn chỉ xem được phần được giao, không tải được bản ký của cả phiếu.');
    }
    const file = (await pool.query('SELECT name, mime, sha256, object_key FROM budget_signed_files WHERE id = $1 AND plan_id = $2',
      [idOf(req.params.fileId), id])).rows[0];
    if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
    const data = await getObject(file.object_key);
    await audit(pool, req.user.id, 'PLAN_SIGNED_DOWNLOAD', 'budget_plan', id, null, { sha256: file.sha256 });
    res.json({ name: file.name, mime: file.mime, contentBase64: data.toString('base64') });
  }));

  // Cấp ký không duyệt thì FAD trả lại người lập.
  router.post('/:id/signing', requirePermission('budget_plan.edit', 'budget_plan.apply'), h(async (req, res) => {
    const user = req.user;
    const id = idOf(req.params.id);
    const { reason, revision } = returned.parse(req.body);
    await tx(async (c) => {
      const plan = await loadPlan(c, id, true);
      assertFresh(revision, plan.revision);
      assertMayAttach(plan, user);
      await snapshot(c, id, user.id, reason);
      await c.query("UPDATE budget_plans SET status = 'RETURNED', revision = revision + 1 WHERE id = $1", [id]);
      await record(c, { type: 'budget_plan', id, step: 'FAD_BUDGET', actorId: user.id, decision: 'RETURN', comment: reason, kind: 'CONTROL' });
      await audit(c, user.id, 'PLAN_SIGNING_RETURN', 'budget_plan', id, { status: 'CHO_KY' }, { status: 'RETURNED' });
    });
    res.json({ status: 'RETURNED' });
  }));
}

module.exports = { files, registerSigning, saveFiles, signerInfo, signingInfo };
