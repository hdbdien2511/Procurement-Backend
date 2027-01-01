const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { getObject } = require('../../shared/storage');
const closing = require('./closing');
const { ANY, REVIEWERS, idOf, wrap } = require('./http');
const queries = require('./queries');
const repo = require('./repo');
const { SUBMIT } = require('./rules');
const vendor = require('./vendor');

// Người đề xuất hoặc điều phối; quyền trên từng hồ sơ kiểm trong service.
const LEADS = [...SUBMIT, 'review.coordinate'];
const reasonBody = z.object({ reason: z.string().trim().min(10, 'Cần ghi lý do tối thiểu 10 ký tự.').max(2000) });

function registerClosingRoutes(router) {
  const onCase = (path, permissions, fn) => router.post(`/cases/:id/${path}`, requirePermission(...permissions), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    res.json(await tx((c) => fn(c, req, id)) || { ok: true });
  }));

  onCase('baseline', LEADS, (c, req, id) => {
    const b = z.object({ fileId: z.number().int().positive() }).parse(req.body);
    return closing.setBaseline(c, req.user, id, b.fileId);
  });
  onCase('submit', LEADS, async (c, req, id) => {
    const b = z.object({ reason: z.string().trim().max(2000).nullish() }).parse(req.body);
    return { status: await closing.submit(c, req.user, id, b.reason) };
  });
  onCase('recall', SUBMIT, (c, req, id) => closing.recall(c, req.user, id, reasonBody.parse(req.body).reason));
  onCase('vendor-export', LEADS, (c, req, id) => vendor.exportBaseline(c, req.user, id));
  onCase('vendor-agreed', LEADS, (c, req, id) => vendor.vendorAgreed(c, req.user, id));

  router.post('/parts/:partId/baseline-confirm', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    const { revision } = z.object({ revision: z.string().max(64) }).parse(req.body);
    await tx((c) => closing.confirmBaseline(c, req.user, id, revision));
    res.json({ ok: true });
  }));

  router.post('/parts/:partId/reopen', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.partId);
    const b = reasonBody.parse(req.body);
    await tx((c) => closing.reopenPart(c, req.user, id, b.reason));
    res.json({ ok: true });
  }));

  router.get('/exports/:exportId', requirePermission(...ANY), wrap(async (req, res) => {
    const id = idOf(req.params.exportId);
    const row = (await pool.query('SELECT case_id, name, sha256, object_key FROM review_exports WHERE id = $1', [id])).rows[0];
    if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy bản xuất.');
    await queries.visibleFiles(req.user, row.case_id);
    const data = await getObject(row.object_key);
    await repo.log(pool, req.user.id, 'DOWNLOAD', row.case_id, { exportId: id, sha256: row.sha256 });
    res.json({ name: row.name, contentBase64: data.toString('base64') });
  }));
}

module.exports = { registerClosingRoutes };
