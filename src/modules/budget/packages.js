// FAD lập gói trình từ các phiếu đã duyệt cấp Khối, ghi nhận quyết định CEO, HĐQT, ĐHĐCĐ kèm bằng chứng.
const { randomUUID } = require('crypto');
const express = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, requirePermission } = require('../identity/index');
const { announce } = require('../platform/index');
const { record } = require('../workflow/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { putObject } = require('../../shared/storage');
const { prepare } = require('../../shared/upload');
const { isIsoDate } = require('../../shared/dates');
const { decidersFor, leadersOf, mail, withPermission } = require('./notify');
const { LEVELS, LEVEL_LABEL, UNREADY_STATUSES, decide, diffPackages, mayDecide } = require('./package-rules');
const { loadLines, snapshotPlan } = require('./repo');

const packagesRouter = express.Router();
packagesRouter.use(authenticate);

const idOf = (value) => z.coerce.number().int().positive().parse(value);
const yearOf = (value) => z.coerce.number().int().min(2000).max(2100).parse(value);
const viewers = requirePermission('budget_package.manage', 'budget_package.decide');

const SELECT = `SELECT p.id, p.year, p.version, p.status, p.level, p.total::float8 AS total, p.missing_reason AS "missingReason",
    p.created_at AS "createdAt", (SELECT full_name FROM public_users WHERE id = p.created_by) AS "createdBy",
    (SELECT jsonb_agg(jsonb_build_object('planId', s->'planId', 'division', s->'division', 'total', s->'total')) FROM jsonb_array_elements(p.snapshot) s) AS plans
  FROM budget_packages p`;

// Phiếu chờ trình, và những Phòng ban chưa sẵn sàng của năm.
async function readiness(c, year) {
  // Phiếu đã nằm trong gói được ĐHĐCĐ duyệt thì không trình lại.
  const ready = (await c.query(
    `SELECT p.id, p.division, p.status FROM budget_plans p WHERE p.year = $1 AND p.status = 'APPROVED'
       AND NOT EXISTS (SELECT 1 FROM budget_packages k WHERE k.status = 'APPROVED' AND k.snapshot @> jsonb_build_array(jsonb_build_object('planId', p.id)))
     ORDER BY p.division`, [year],
  )).rows;
  const unfinished = (await c.query(
    'SELECT division FROM budget_plans WHERE year = $1 AND status = ANY($2)', [year, UNREADY_STATUSES],
  )).rows.map((r) => r.division);
  const absent = (await c.query(
    `SELECT d.code FROM public_divisions d WHERE d.active AND d.budget_control
       AND NOT EXISTS (SELECT 1 FROM budget_plans p WHERE p.year = $1 AND p.division = d.code AND p.status <> 'CANCELLED')`, [year],
  )).rows.map((r) => r.code);
  return { ready, missing: [...new Set([...unfinished, ...absent])].sort() };
}

packagesRouter.get('/', viewers, h(async (req, res) => {
  const year = yearOf(req.query.year);
  const packages = (await pool.query(`${SELECT} WHERE p.year = $1 ORDER BY p.version DESC`, [year])).rows;
  const ids = packages.map((p) => p.id);
  const decisions = (await pool.query(
    `SELECT d.package_id AS "packageId", d.level, d.decision, d.document_no AS "documentNo", to_char(d.document_date, 'YYYY-MM-DD') AS "documentDate",
            d.reason, d.return_to AS "returnTo", d.divisions, d.recorded_at AS "recordedAt",
            (SELECT full_name FROM public_users WHERE id = d.recorded_by) AS "recordedBy"
     FROM budget_package_decisions d WHERE d.package_id = ANY($1) ORDER BY d.id`, [ids],
  )).rows;
  const files = (await pool.query(
    `SELECT id, package_id AS "packageId", category, name, version, note FROM budget_attachments WHERE package_id = ANY($1) ORDER BY id`, [ids],
  )).rows;
  const { ready, missing } = await readiness(pool, year);
  res.json({
    packages: packages.map((p) => ({
      ...p,
      plans: p.plans || [],
      decisions: decisions.filter((d) => d.packageId === p.id),
      files: files.filter((f) => f.packageId === p.id),
    })),
    ready: ready.length,
    missing,
  });
}));

// Việc gói trình, phát hành, áp dụng đang chờ chính người gọi. Chỉ để hiển thị, quyền vẫn kiểm ở từng thao tác.
packagesRouter.get('/pending', requirePermission('budget_package.decide', 'budget_cycle.manage', 'budget_plan.apply'), h(async (req, res) => {
  const { user } = req;
  const has = (p) => user.permissions.includes(p);
  const decide = has('budget_package.decide')
    ? (await pool.query("SELECT year, version, level FROM budget_packages WHERE status = 'PENDING' ORDER BY year")).rows.filter((p) => mayDecide(user, p.level))
    : [];
  const publish = has('budget_cycle.manage')
    ? (await pool.query("SELECT year, publish_request AS request FROM budget_cycles WHERE publish_request IS NOT NULL AND status <> 'CLOSED' ORDER BY year")).rows
      .filter((c) => c.request.by !== user.id).map((c) => ({ year: c.year }))
    : [];
  const apply = has('budget_plan.apply') && user.writeAll
    ? (await pool.query(
      `SELECT DISTINCT p.year FROM budget_packages p JOIN budget_plans b ON b.status = 'APPROVED'
         AND p.snapshot @> jsonb_build_array(jsonb_build_object('planId', b.id))
       WHERE p.status = 'APPROVED' ORDER BY p.year`,
    )).rows
    : [];
  res.json({ decide, publish, apply });
}));

packagesRouter.get('/compare', viewers, h(async (req, res) => {
  const ids = [idOf(req.query.from), idOf(req.query.to)];
  const found = (await pool.query('SELECT id, year, version, snapshot FROM budget_packages WHERE id = ANY($1)', [ids])).rows;
  const [from, to] = ids.map((id) => found.find((p) => p.id === id));
  if (!from || !to) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy gói trình.');
  if (from.year !== to.year) throw new HttpError(400, 'VALIDATION', 'Chỉ so được hai gói của cùng một năm.');
  res.json({ fromVersion: from.version, toVersion: to.version, ...diffPackages(from.snapshot, to.snapshot) });
}));

packagesRouter.post('/', requirePermission('budget_package.manage'), h(async (req, res) => {
  const body = z.object({ year: z.number().int().min(2000).max(2100), missingReason: z.string().trim().max(1000).nullish() }).parse(req.body);
  const id = await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`budget_package:${body.year}`]);
    if ((await c.query("SELECT 1 FROM budget_packages WHERE year = $1 AND status = 'PENDING'", [body.year])).rowCount) {
      throw new HttpError(409, 'BAD_STATE', 'Năm này đang có gói trình chờ quyết định.');
    }
    const { ready, missing } = await readiness(c, body.year);
    if (!ready.length) throw new HttpError(409, 'BAD_STATE', 'Chưa có phiếu nào đã duyệt cấp Khối để trình.');
    if (missing.length && !body.missingReason) {
      throw new HttpError(400, 'REASON_REQUIRED', `Còn Phòng ban chưa sẵn sàng: ${missing.join(', ')}. Cần ghi lý do trình khi chưa đủ.`);
    }
    const snapshot = [];
    for (const plan of ready) {
      const lines = await loadLines(c, plan.id);
      snapshot.push({ planId: plan.id, division: plan.division, total: lines.reduce((s, l) => s + l.amount, 0), lines });
    }
    const total = snapshot.reduce((s, p) => s + p.total, 0);
    const packageId = (await c.query(
      `INSERT INTO budget_packages (year, version, total, snapshot, missing_reason, created_by)
       VALUES ($1, (SELECT COALESCE(MAX(version), 0) + 1 FROM budget_packages WHERE year = $1), $2, $3, $4, $5) RETURNING id`,
      [body.year, total, JSON.stringify(snapshot), missing.length ? body.missingReason : null, req.user.id],
    )).rows[0].id;
    await audit(c, req.user.id, 'PACKAGE_CREATE', 'budget_package', String(packageId), null,
      { year: body.year, total, plans: snapshot.map((p) => p.planId), missing, missingReason: body.missingReason || null });
    await announce(c, `Gói ngân sách năm ${body.year} đã lập`, `Chờ CEO phê duyệt, ${snapshot.length} Phòng ban.`, req.user.id);
    await mail(c, await decidersFor(c, 'CEO'), {
      subject: `Gói ngân sách năm ${body.year} chờ phê duyệt`, body: `Gói gồm ${snapshot.length} Phòng ban, chờ ghi nhận quyết định của CEO.`, path: '/consolidation',
    });
    return packageId;
  });
  res.status(201).json({ id });
}));

const file = z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1) });

async function saveFiles(c, pack, prepared, category, note, userId) {
  for (const f of prepared) {
    const objectKey = randomUUID();
    await putObject(objectKey, f.data, f.mime);
    const version = (await c.query(
      'SELECT COALESCE(MAX(version), 0) + 1 AS v FROM budget_attachments WHERE package_id = $1 AND category = $2 AND lower(name) = lower($3)',
      [pack.id, category, f.name],
    )).rows[0].v;
    await c.query(
      `INSERT INTO budget_attachments (year, package_id, category, file_group, version, name, mime, size, sha256, object_key, scan_status, note, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [pack.year, pack.id, category, randomUUID(), version, f.name, f.mime, f.size, f.sha256, objectKey, f.scanStatus, note, userId],
    );
  }
}

const lockPackage = async (c, id) => {
  const pack = (await c.query('SELECT id, year, version, status, level, snapshot FROM budget_packages WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!pack) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy gói trình.');
  return pack;
};

// Tài liệu trình của FAD kèm theo gói.
packagesRouter.post('/:id/files', requirePermission('budget_package.manage'), h(async (req, res) => {
  const body = z.object({ files: z.array(file).min(1).max(20), note: z.string().trim().max(500).nullish() }).parse(req.body);
  const prepared = await prepare(body.files);
  await tx(async (c) => {
    const pack = await lockPackage(c, idOf(req.params.id));
    if (pack.status !== 'PENDING') throw new HttpError(409, 'LOCKED', 'Gói đã có kết quả cuối, không thêm tệp được.');
    await saveFiles(c, pack, prepared, 'SUBMISSION', body.note || null, req.user.id);
    await audit(c, req.user.id, 'PACKAGE_FILE_ADD', 'budget_package', String(pack.id), null, { files: prepared.map((f) => ({ name: f.name, sha256: f.sha256 })) });
  });
  res.status(201).json({ ok: true });
}));

const decisionSchema = z.object({
  level: z.enum(LEVELS),
  decision: z.enum(['APPROVE', 'REJECT']),
  documentNo: z.string().trim().min(1, 'Cần số văn bản.').max(100),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Cần ngày văn bản.').refine(isIsoDate, 'Ngày không tồn tại.'),
  reason: z.string().trim().max(1000).nullish(),
  returnTo: z.enum(['FAD', 'DIVISION']).nullish(),
  divisions: z.array(z.string().max(50)).max(200).nullish(),
  files: z.array(file).min(1, 'Cần đính tệp bằng chứng.').max(20),
});

packagesRouter.post('/:id/decisions', requirePermission('budget_package.decide'), h(async (req, res) => {
  const user = req.user;
  const body = decisionSchema.parse(req.body);
  if (new Date(`${body.documentDate}T00:00:00+07:00`) > new Date()) throw new HttpError(400, 'VALIDATION', 'Ngày văn bản không được ở tương lai.');
  const prepared = await prepare(body.files);
  const result = await tx(async (c) => {
    const pack = await lockPackage(c, idOf(req.params.id));
    if (!mayDecide(user, body.level)) throw new HttpError(403, 'FORBIDDEN_ROLE', `Vai trò của bạn không ghi được quyết định của ${LEVEL_LABEL[body.level]}.`);
    const next = decide(pack, body);
    if (next.error) throw new HttpError(next.error.code.endsWith('REQUIRED') ? 400 : 409, next.error.code, next.error.message);
    const reject = body.decision === 'REJECT';
    const returnTo = reject ? body.returnTo || 'FAD' : null;
    const inPackage = new Map(pack.snapshot.map((p) => [p.division, p.planId]));
    const divisions = returnTo === 'DIVISION' ? body.divisions : null;
    if (divisions?.some((d) => !inPackage.has(d))) throw new HttpError(400, 'BAD_DIVISION', 'Phòng ban không nằm trong gói trình.');
    await c.query(
      `INSERT INTO budget_package_decisions (package_id, level, decision, document_no, document_date, reason, return_to, divisions, recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [pack.id, body.level, body.decision, body.documentNo, body.documentDate, body.reason || null, returnTo, divisions, user.id],
    );
    await saveFiles(c, pack, prepared, 'APPROVAL_PROOF', `${LEVEL_LABEL[body.level]} ${body.documentNo}`, user.id);
    await c.query(
      `UPDATE budget_packages SET status = $2, level = $3, decided_at = CASE WHEN $2 = 'PENDING' THEN NULL ELSE now() END WHERE id = $1`,
      [pack.id, next.status, next.level],
    );
    // Trả về Phòng ban: phiếu quay lại để sửa và đi lại luồng duyệt.
    for (const division of divisions || []) {
      const planId = inPackage.get(division);
      const comment = `${LEVEL_LABEL[body.level]} từ chối: ${body.reason}`;
      await snapshotPlan(c, planId, user.id, comment);
      await c.query("UPDATE budget_plans SET status = 'RETURNED', approved_at = NULL WHERE id = $1 AND status = 'APPROVED'", [planId]);
      await c.query('UPDATE budget_assignments SET submitted_at = NULL WHERE plan_id = $1', [planId]);
      await record(c, { type: 'budget_plan', id: planId, step: 'FAD_BUDGET', actorId: user.id, decision: 'RETURN', comment });
    }
    await audit(c, user.id, `PACKAGE_${body.decision}`, 'budget_package', String(pack.id), { status: pack.status, level: pack.level },
      { ...next, documentNo: body.documentNo, documentDate: body.documentDate, reason: body.reason || null, returnTo, divisions });
    await announce(c, `Gói ngân sách năm ${pack.year} v${pack.version}: ${LEVEL_LABEL[body.level]} ${reject ? 'từ chối' : 'đã duyệt'}`,
      reject ? body.reason : `Văn bản ${body.documentNo}.`, user.id);
    await mail(c, [
      ...await withPermission(c, 'budget_package.manage'),
      ...(divisions ? await leadersOf(c, divisions) : []),
    ], {
      subject: `Gói ngân sách năm ${pack.year} v${pack.version}: ${LEVEL_LABEL[body.level]} ${reject ? 'từ chối' : 'đã duyệt'}`,
      body: reject ? `Lý do: ${body.reason}` : `Văn bản ${body.documentNo}.`, path: '/consolidation',
    });
    if (next.status === 'PENDING') {
      await mail(c, await decidersFor(c, next.level), {
        subject: `Gói ngân sách năm ${pack.year} v${pack.version} chờ ${LEVEL_LABEL[next.level]}`,
        body: `Cấp trước đã duyệt theo văn bản ${body.documentNo}.`, path: '/consolidation',
      });
    }
    return next;
  });
  res.json(result);
}));

module.exports = { packagesRouter };
