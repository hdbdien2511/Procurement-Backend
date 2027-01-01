const { z } = require('zod');
const { requirePermission, userProfile } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { getObject } = require('../../shared/storage');
const { isIsoDate } = require('../../shared/dates');
const wordSessions = require('./word-sessions');
const { costCodesFor } = require('../catalog/index');
const approval = require('./approval');
const cases = require('./cases');
const changes = require('./changes');
const discussion = require('./discussion');
const { EXTENSIONS, MAX_FILE_BYTES, MAX_TOTAL_BYTES } = require('./file-policy');
const { ANY, REVIEWERS, idOf, wrap } = require('./http');
const { load } = require('./mail-store');
const queries = require('./queries');
const repo = require('./repo');
const signing = require('./signing');
const { CONTRACT_KINDS, KIND_CODES, CONFIRM, DOC_CODES, DOC_TYPES, SUBMIT, submitPermission } = require('./rules');
const uploads = require('./uploads');

const files = z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1), related: z.boolean().optional() })).min(1).max(20);
// related: chứng từ kèm theo, không phải văn bản cần rà soát.
const withRelated = (prepared, input) => prepared.map((f, i) => ({ ...f, related: Boolean(input[i].related) }));
const optional = (max) => z.string().trim().max(max).nullish();
const summaryText = z.string().trim().min(5, 'Ghi một dòng đã sửa gì, còn lưu ý gì (từ 5 ký tự).').max(2000);
const resolveIds = z.array(z.number().int().positive()).max(50).optional();
const reasonBody = z.object({ reason: z.string().trim().min(1, 'Cần ghi lý do.').max(2000) });

const newCase = z.object({
  docType: z.enum(['TO_TRINH', 'HOP_DONG', 'PHU_LUC']),
  title: z.string().trim().min(5, 'Tiêu đề từ 5 ký tự.').max(250),
  urgent: z.boolean().nullish(),
  urgentReason: optional(500),
  neededBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD.').refine(isIsoDate, 'Ngày không tồn tại.').nullish(),
  prCode: optional(50),
  budgetCode: optional(50),
  amount: z.number().min(0).max(1e15).nullish(),
  currency: z.enum(['VND', 'USD', 'HKD']).nullish(),
  supplierName: optional(200),
  sourceCaseId: z.number().int().positive().nullish(),
  contractKind: z.enum(KIND_CODES).nullish(),
  note: optional(5000),
  files,
});

function registerCaseRoutes(router) {
  router.get('/meta', requirePermission(...ANY), wrap(async (req, res) => {
    const profile = await userProfile(pool, req.user.id);
    res.json({
      // Gợi ý khi lập tờ trình: đúng các mã Phòng ban của người lập được dùng.
      budgetCodes: await costCodesFor(pool, profile.department || req.user.divisions?.[0]),
      docTypes: DOC_TYPES,
      contractKinds: CONTRACT_KINDS,
      limits: { maxFileBytes: MAX_FILE_BYTES, maxTotalBytes: MAX_TOTAL_BYTES, extensions: EXTENSIONS },
      mailMode: (await load()).mode,
    });
  }));

  router.get('/route-preview', requirePermission(...SUBMIT), wrap(async (req, res) => {
    const { docType } = z.object({ docType: z.enum(DOC_CODES) }).parse(req.query);
    res.json(await cases.previewRoute(pool, req.user, docType));
  }));

  router.get('/source-options', requirePermission(...SUBMIT), wrap(async (req, res) => {
    res.json(await cases.sourceOptions(pool, req.user));
  }));

  router.get('/cases', requirePermission(...ANY), wrap(async (req, res) => {
    const q = z.object({
      scope: z.enum(['mine', 'queue', 'all']).default('mine'),
      status: z.string().max(20).optional(),
      docType: z.string().max(20).optional(),
    }).parse(req.query);
    res.json(await queries.listCases(req.user, q));
  }));

  router.get('/changes', requirePermission(...ANY), wrap(async (req, res) => {
    const ids = z.string().regex(/^\d+(,\d+){0,49}$/).parse(req.query.ids).split(',').map(Number);
    res.json(await changes.summaries(req.user, ids));
  }));

  // Xem nội dung thay đổi được ghi nhật ký (QT03-BR-12).
  router.get('/cases/:id/changes', requirePermission(...ANY), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const result = await changes.changesOf(req.user, id);
    if (result) await repo.log(pool, req.user.id, 'VIEW_CHANGES', id);
    res.json(result);
  }));

  router.post('/cases', requirePermission(...SUBMIT), wrap(async (req, res) => {
    const b = newCase.parse(req.body);
    if (!req.user.permissions.includes(submitPermission(b.docType))) {
      throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền gửi loại hồ sơ này.');
    }
    if (b.urgent && !b.urgentReason) throw new HttpError(400, 'VALIDATION', 'Hồ sơ khẩn phải có lý do.');
    const prepared = withRelated(await uploads.prepare(b.files), b.files);
    const kase = await tx((c) => cases.createCase(c, req.user, b, prepared));
    res.status(201).json({ id: kase.id, code: kase.code });
  }));

  // Bổ sung giá trị, mã ngân sách còn thiếu (hồ sơ vào bằng email, hồ sơ cũ). Giá trị đã có thì không sửa ở đây.
  router.put('/cases/:id/value', requirePermission(...SUBMIT, 'review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      amount: z.number().positive().max(1e15).nullish(),
      currency: z.enum(['VND', 'USD', 'HKD']).nullish(),
      budgetCode: optional(50),
    }).parse(req.body);
    await tx((c) => cases.fillValue(c, req.user, id, b));
    res.json({ ok: true });
  }));

  // Đính chính từ bước theo dõi hợp đồng về hồ sơ này; chỉ người xem được hồ sơ.
  router.get('/cases/:id/corrections', requirePermission(...ANY), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    await queries.visibleFiles(req.user, id);
    res.json((await pool.query(
      `SELECT id, number, field, old_value AS old, new_value AS next, reason, status, requested_name AS "requestedName",
         decided_name AS "decidedName" FROM public_contract_corrections WHERE case_id = $1 OR source_case_id = $1 ORDER BY id DESC`, [id],
    )).rows);
  }));

  router.get('/cases/:id', requirePermission(...ANY), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const detail = await queries.caseDetail(req.user, id);
    await repo.log(pool, req.user.id, 'VIEW', id);
    res.json(detail);
  }));

  router.post('/cases/:id/versions', requirePermission(...SUBMIT), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ files, note: summaryText, resolveIds }).parse(req.body);
    const prepared = withRelated(await uploads.prepare(b.files), b.files);
    const round = await tx(async (c) => {
      const n = await cases.addVersion(c, req.user, id, prepared, null);
      await discussion.summarize(c, req.user, id, b.note, 'SHARED', b.resolveIds);
      return n;
    });
    res.status(201).json({ round });
  }));

  router.post('/cases/:id/review-files', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ files, basedOnRound: z.number().int().min(1), note: summaryText, resolveIds }).parse(req.body);
    const prepared = await uploads.prepare(b.files);
    await tx(async (c) => {
      await cases.addReviewFiles(c, req.user, id, prepared, b.basedOnRound);
      await discussion.summarize(c, req.user, id, b.note, 'INTERNAL', b.resolveIds);
    });
    res.status(201).json({ ok: true });
  }));

  router.post('/cases/:id/files/:fileId/related', requirePermission(...SUBMIT, ...REVIEWERS, 'review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const fileId = idOf(req.params.fileId);
    const b = z.object({ related: z.boolean() }).parse(req.body);
    await tx((c) => cases.setRelated(c, req.user, id, fileId, b.related));
    res.json({ ok: true });
  }));

  router.post('/cases/:id/files/:fileId/remove', requirePermission(...SUBMIT, ...REVIEWERS), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const fileId = idOf(req.params.fileId);
    await tx((c) => cases.removeFile(c, req.user, id, fileId));
    res.json({ ok: true });
  }));

  router.post('/cases/:id/signed-files', requirePermission(...SUBMIT), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ files }).parse(req.body);
    const prepared = await uploads.prepare(b.files);
    await tx((c) => signing.addSignedFiles(c, req.user, id, prepared));
    res.status(201).json({ ok: true });
  }));

  router.post('/cases/:id/signing', requirePermission(...CONFIRM), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      revision: z.string().max(64),
      decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
      signer: optional(200),
      signedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD.').refine(isIsoDate, 'Ngày không tồn tại.').nullish(),
      documentNo: optional(100),
      amount: z.number().min(0).max(1e15).nullish(),
      reason: optional(2000),
      lineId: z.number().int().positive().nullish(),
      reserveAmount: z.number().min(0.01).max(1e15).nullish(),
      noReserveReason: optional(500),
      reserveDiffReason: optional(500),
      noSourceReason: optional(500),
    }).parse(req.body);
    const status = await tx((c) => signing.confirmSigning(c, req.user, id, b));
    res.json({ status });
  }));

  router.post('/cases/:id/approval', requirePermission('review_case.approve'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      revision: z.string().max(64),
      decision: z.enum(['APPROVE', 'RETURN', 'REJECT']),
      reason: optional(2000),
      lineId: z.number().int().positive().nullish(),
      reserveAmount: z.number().min(0.01).max(1e15).nullish(),
      noReserveReason: optional(500),
      reserveDiffReason: optional(500),
      noSourceReason: optional(500),
    }).parse(req.body);
    const status = await tx((c) => approval.decide(c, req.user, id, b));
    res.json({ status });
  }));

  router.post('/cases/:id/external', requirePermission('review_case.approve'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      revision: z.string().max(64),
      files,
      signer: z.string().trim().min(1, 'Cần nhập người ký.').max(200),
      signedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày dạng YYYY-MM-DD.').refine(isIsoDate, 'Ngày không tồn tại.'),
      documentNo: optional(100),
      reason: z.string().trim().min(10, 'Cần ghi lý do tối thiểu 10 ký tự.').max(1000),
    }).parse(req.body);
    const prepared = await uploads.prepare(b.files);
    await tx((c) => approval.recordExternal(c, req.user, id, b, prepared));
    res.status(201).json({ ok: true });
  }));

  router.post('/cases/:id/external/decision', requirePermission('review_case.approve'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      revision: z.string().max(64),
      decision: z.enum(['CONFIRM', 'REJECT']),
      reason: optional(2000),
      lineId: z.number().int().positive().nullish(),
      reserveAmount: z.number().min(0.01).max(1e15).nullish(),
      noReserveReason: optional(500),
      reserveDiffReason: optional(500),
      noSourceReason: optional(500),
    }).parse(req.body);
    const status = await tx((c) => approval.decideExternal(c, req.user, id, b));
    res.json({ status });
  }));

  router.post('/cases/:id/comments', requirePermission(...SUBMIT, ...REVIEWERS, 'review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({
      body: z.string().trim().min(1).max(5000),
      visibility: z.enum(['INTERNAL', 'SHARED']).default('INTERNAL'),
      status: z.enum(['NOTE', 'OPEN']).default('NOTE'),
      parentId: z.number().int().positive().nullish(),
      mentions: z.array(z.number().int().positive()).max(20).optional(),
    }).parse(req.body);
    await tx((c) => discussion.post(c, req.user, id, b));
    res.status(201).json({ ok: true });
  }));

  router.post('/cases/:id/comments/:messageId/status', requirePermission(...SUBMIT, ...REVIEWERS, 'review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const messageId = idOf(req.params.messageId);
    const b = z.object({ status: z.enum(['OPEN', 'RESOLVED']) }).parse(req.body);
    await tx((c) => discussion.setStatus(c, req.user, id, messageId, b.status));
    res.json({ ok: true });
  }));

  router.post('/files/:fileId/word-link', requirePermission(...REVIEWERS), wrap(async (req, res) => {
    res.status(201).json(await wordSessions.createLink(req.user, idOf(req.params.fileId)));
  }));

  router.get('/files/:fileId', requirePermission(...ANY), wrap(async (req, res) => {
    const file = await queries.fileForDownload(req.user, idOf(req.params.fileId));
    const data = await getObject(file.objectKey);
    await repo.log(pool, req.user.id, 'DOWNLOAD', file.caseId, { fileId: file.id, sha256: file.sha256 });
    res.json({ name: file.name, mime: file.mime, contentBase64: data.toString('base64') });
  }));

  router.post('/cases/:id/parts', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = reasonBody.extend({ part: z.enum(['FINANCE', 'LEGAL']) }).parse(req.body);
    await tx((c) => cases.addPart(c, req.user, id, b.part, b.reason));
    res.status(201).json({ ok: true });
  }));

  router.post('/cases/:id/withdraw', requirePermission(...SUBMIT), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = reasonBody.parse(req.body);
    await tx((c) => cases.withdraw(c, req.user, id, b.reason));
    res.json({ ok: true });
  }));

  router.post('/cases/:id/reopen', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = reasonBody.parse(req.body);
    await tx((c) => cases.reopen(c, req.user, id, b.reason));
    res.json({ ok: true });
  }));

  router.post('/cases/:id/merge', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ intoId: z.number().int().positive() }).parse(req.body);
    await tx((c) => cases.merge(c, req.user, id, b.intoId));
    res.json({ ok: true });
  }));

  router.post('/cases/:id/classify', requirePermission('review.coordinate'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = z.object({ docType: z.enum(DOC_CODES) }).parse(req.body);
    await tx((c) => cases.classify(c, req.user, id, b.docType));
    res.json({ ok: true });
  }));
}

module.exports = { registerCaseRoutes };
