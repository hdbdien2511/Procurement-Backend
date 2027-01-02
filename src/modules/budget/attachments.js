// Tệp của ngân sách: mẫu phát hành theo năm, minh chứng theo phiếu và mã chi phí. Tải lại cùng tên tạo phiên bản mới.
const { randomUUID } = require('crypto');
const express = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertViewDivision, assertWriteDivision, authenticate, can, requirePermission } = require('../identity/index');
const { isNamed } = require('../workflow/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { getObject, putObject } = require('../../shared/storage');
const { prepare } = require('../../shared/upload');
const { EDITABLE, assertYearOpen, assertVisible, assignmentsOf, loadPlan } = require('./repo');
const { lockedError } = require('./cycle-rules');
const { inScope, restrictionOf, viewRestrictionOf } = require('./scope');

const attachmentsRouter = express.Router();
attachmentsRouter.use(authenticate);

const idOf = (value) => z.coerce.number().int().positive().parse(value);

// Đang chờ duyệt phát hành thì người trình không đổi chứng từ, như với số liệu.
async function assertNotSubmitted(c, plan, user) {
  if (!plan.fad_draft) return;
  const request = (await c.query('SELECT publish_request AS request FROM budget_cycles WHERE year = $1', [plan.year])).rows[0]?.request;
  if (request?.by === user.id && request.divisions.includes(plan.division)) {
    throw new HttpError(409, 'LOCKED', 'Đang chờ duyệt phát hành. Rút lại yêu cầu rồi mới đổi chứng từ.');
  }
}

// Người bị giới hạn phạm vi chỉ đụng được tệp của mã chi phí mình được giao. writing: chỉ tính phần chưa nộp.
async function assertCode(c, plan, user, costCode, writing) {
  if (!costCode) return;
  const assignments = await assignmentsOf(c, plan.id);
  const mine = writing ? restrictionOf(assignments, user) : viewRestrictionOf(assignments, user, isNamed(plan.flow, user));
  if (!mine) return;
  const code = (await c.query('SELECT budget_level AS "budgetLevel" FROM public_cost_codes WHERE code = $1', [costCode])).rows[0];
  const open = writing ? mine.filter((a) => !a.submittedAt) : mine;
  if (!inScope(open, { costCode, budgetLevel: code?.budgetLevel })) {
    throw new HttpError(403, 'OUT_OF_SCOPE', `Bạn không được giao mã chi phí ${costCode}.`);
  }
}

async function viewablePlan(c, id, user) {
  const plan = await loadPlan(c, id);
  await assertVisible(c, user, id);
  if (!isNamed(plan.flow, user)) assertViewDivision(user, plan.division);
  return plan;
}

const SELECT = `SELECT a.id, a.year, a.plan_id AS "planId", a.cost_code AS "costCode", a.category, a.file_group AS "fileGroup",
    a.version, a.name, a.size, a.note, a.uploaded_at AS "uploadedAt",
    (SELECT full_name FROM public_users WHERE id = a.uploaded_by) AS "uploadedByName"
  FROM budget_attachments a`;

// planId: tệp của phiếu (lọc theo phạm vi được giao) kèm mẫu phát hành của năm. year: chỉ mẫu phát hành.
attachmentsRouter.get('/', requirePermission('budget_plan.view', 'budget_cycle.manage'), h(async (req, res) => {
  const q = z.object({ planId: z.coerce.number().int().optional(), year: z.coerce.number().int().optional() }).parse(req.query);
  if (!q.planId) {
    res.json((await pool.query(`${SELECT} WHERE a.year = $1 AND a.category = 'TEMPLATE' AND a.removed_at IS NULL ORDER BY a.name, a.version DESC`, [q.year])).rows);
    return;
  }
  const plan = await viewablePlan(pool, q.planId, req.user);
  const rows = (await pool.query(
    `${SELECT} WHERE (a.plan_id = $1 OR (a.category = 'TEMPLATE' AND a.year = $2)) AND a.removed_at IS NULL ORDER BY a.category, a.cost_code NULLS FIRST, a.name, a.version DESC`,
    [plan.id, plan.year],
  )).rows;
  const mine = viewRestrictionOf(await assignmentsOf(pool, plan.id), req.user, isNamed(plan.flow, req.user));
  if (!mine) {
    res.json(rows);
    return;
  }
  const levels = new Map((await pool.query('SELECT code, budget_level FROM public_cost_codes')).rows.map((r) => [r.code, r.budget_level]));
  res.json(rows.filter((r) => !r.costCode || inScope(mine, { costCode: r.costCode, budgetLevel: levels.get(r.costCode) })));
}));

const uploadSchema = z.object({
  category: z.enum(['TEMPLATE', 'EVIDENCE']),
  planId: z.number().int().positive().optional(),
  year: z.number().int().min(2000).max(2100).optional(),
  costCode: z.string().trim().max(50).nullish(),
  note: z.string().trim().max(500).nullish(),
  files: z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1) })).min(1).max(20),
});

attachmentsRouter.post('/', requirePermission('budget_plan.edit', 'budget_cycle.manage'), h(async (req, res) => {
  const user = req.user;
  const body = uploadSchema.parse(req.body);
  const template = body.category === 'TEMPLATE';
  if (template ? !body.year : !body.planId) throw new HttpError(400, 'VALIDATION', 'Thiếu phiếu hoặc năm ngân sách.');
  if (!can(user, template ? 'budget_cycle.manage' : 'budget_plan.edit')) throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền đính tệp này.');
  const prepared = await prepare(body.files, { images: !template });
  await tx(async (c) => {
    let { year } = body;
    let planId = null;
    let costCode = null;
    if (template) {
      const cycle = (await c.query('SELECT status FROM budget_cycles WHERE year = $1 FOR UPDATE', [year])).rows[0];
      if (!cycle) throw new HttpError(404, 'NOT_FOUND', 'Chưa có kỳ ngân sách năm này.');
      const locked = lockedError(cycle.status, can(user, 'budget_locked.edit'));
      if (locked) throw new HttpError(409, locked.code, locked.message);
    } else {
      const plan = await loadPlan(c, body.planId, true);
      assertWriteDivision(user, plan.division);
      await assertVisible(c, user, plan.id);
      await assertYearOpen(c, plan.year, user);
      if (!EDITABLE.includes(plan.status)) throw new HttpError(409, 'LOCKED', 'Phiếu đã gửi duyệt hoặc đang hiệu lực, không thêm tệp được.');
      await assertNotSubmitted(c, plan, user);
      costCode = body.costCode || null;
      await assertCode(c, plan, user, costCode, true);
      year = plan.year;
      planId = plan.id;
    }
    for (const f of prepared) {
      const last = (await c.query(
        `SELECT file_group AS "fileGroup", version FROM budget_attachments
         WHERE year = $1 AND plan_id IS NOT DISTINCT FROM $2 AND cost_code IS NOT DISTINCT FROM $3 AND category = $4 AND lower(name) = lower($5)
         ORDER BY version DESC LIMIT 1`,
        [year, planId, costCode, body.category, f.name],
      )).rows[0];
      const objectKey = randomUUID();
      await putObject(objectKey, f.data, f.mime);
      const version = (last?.version || 0) + 1;
      await c.query(
        `INSERT INTO budget_attachments (year, plan_id, cost_code, category, file_group, version, name, mime, size, sha256, object_key, scan_status, note, uploaded_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [year, planId, costCode, body.category, last?.fileGroup || randomUUID(), version, f.name, f.mime, f.size, f.sha256, objectKey,
          f.scanStatus, body.note || null, user.id],
      );
      await audit(c, user.id, 'BUDGET_FILE_ADD', planId ? 'budget_plan' : 'budget_cycle', String(planId || year), null,
        { name: f.name, version, costCode, category: body.category, sha256: f.sha256 });
    }
  });
  res.status(201).json({ ok: true });
}));

attachmentsRouter.get('/:id/download', requirePermission('budget_plan.view', 'budget_cycle.manage', 'budget_package.manage', 'budget_package.decide'), h(async (req, res) => {
  const file = (await pool.query('SELECT * FROM budget_attachments WHERE id = $1 AND removed_at IS NULL', [idOf(req.params.id)])).rows[0];
  if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
  if (file.package_id) {
    if (!['budget_package.manage', 'budget_package.decide', 'budget_plan.apply'].some((x) => can(req.user, x))) {
      throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền xem tài liệu của gói trình.');
    }
  } else if (file.plan_id) {
    const plan = await viewablePlan(pool, file.plan_id, req.user);
    await assertCode(pool, plan, req.user, file.cost_code, false);
  }
  const data = await getObject(file.object_key);
  await audit(pool, req.user.id, 'BUDGET_FILE_DOWNLOAD', 'budget_attachment', String(file.id), null, { name: file.name, version: file.version });
  res.json({ name: file.name, mime: file.mime, contentBase64: data.toString('base64') });
}));

// Gỡ chứng từ: chỉ người đã tải lên, khi phiếu còn sửa được. Giữ lại tệp, chỉ đánh dấu đã gỡ.
attachmentsRouter.delete('/:id', requirePermission('budget_plan.edit', 'budget_cycle.manage'), h(async (req, res) => {
  await tx(async (c) => {
    const file = (await c.query(
      `SELECT id, plan_id, file_group, name, uploaded_by FROM budget_attachments WHERE id = $1 AND category = 'EVIDENCE' AND removed_at IS NULL FOR UPDATE`,
      [idOf(req.params.id)],
    )).rows[0];
    if (!file) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy tệp.');
    if (file.uploaded_by !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'Chỉ người tải lên được gỡ tệp này.');
    const plan = await loadPlan(c, file.plan_id, true);
    assertWriteDivision(req.user, plan.division);
    await assertYearOpen(c, plan.year, req.user);
    if (!EDITABLE.includes(plan.status)) throw new HttpError(409, 'LOCKED', 'Phiếu đã gửi duyệt hoặc đang hiệu lực, không gỡ tệp được.');
    await assertNotSubmitted(c, plan, req.user);
    // Gỡ cả các bản cũ cùng tên, nếu không bản trước sẽ hiện lại.
    await c.query('UPDATE budget_attachments SET removed_at = now(), removed_by = $2 WHERE file_group = $1 AND removed_at IS NULL', [file.file_group, req.user.id]);
    await audit(c, req.user.id, 'BUDGET_FILE_REMOVE', 'budget_plan', String(plan.id), { name: file.name }, null);
  });
  res.json({ ok: true });
}));

module.exports = { attachmentsRouter };
