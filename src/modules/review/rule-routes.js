// Danh mục quy tắc rà soát và kết quả áp dụng cho một hồ sơ.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { getObject } = require('../../shared/storage');
const { docxLines } = require('./compare');
const { REVIEWERS, idOf, wrap } = require('./http');
const queries = require('./queries');
const repo = require('./repo');
const { CONTRACT_DOCS, CONTRACT_KINDS, DOC_CODES, KIND_CODES, OPEN_STATUSES, fileSet } = require('./rules');
const { checkDocument } = require('./rule-engine');
const store = require('./rule-store');

const rule = z.object({
  code: z.string().trim().min(1).max(20),
  area: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1).max(250),
  benefit: z.string().trim().max(500).default(''),
  level: z.enum(['BLOCK', 'WARN', 'SUGGEST']),
  docTypes: z.array(z.enum(DOC_CODES)).max(3).default([]),
  contractKinds: z.array(z.enum(KIND_CODES)).max(KIND_CODES.length).default([]),
  checkType: z.enum(['MANUAL', 'REQUIRE', 'FORBID', 'MAX_PERCENT', 'CHANGE_TEXT', 'CHANGE_MONEY', 'CHANGE_PERCENT', 'CHANGE_TIME']),
  keywords: z.string().trim().max(500).default(''),
  threshold: z.number().min(0).max(1000).nullable().default(null),
  active: z.boolean().default(true),
});

function parse(body) {
  const b = rule.parse(body);
  if (['REQUIRE', 'FORBID', 'MAX_PERCENT', 'CHANGE_TEXT'].includes(b.checkType) && !b.keywords) {
    throw new HttpError(400, 'VALIDATION', 'Cách kiểm này cần ít nhất một từ khóa.');
  }
  if (b.checkType === 'MAX_PERCENT' && b.threshold === null) throw new HttpError(400, 'VALIDATION', 'Nhập mức % tối đa.');
  return b;
}

const duplicate = (e) => (e.code === '23505' ? new HttpError(409, 'DUPLICATE', 'Mã quy tắc đã tồn tại.') : e);

const SETTERS = [...REVIEWERS, 'review.coordinate'];

function registerRuleRoutes(router) {
  const coordinate = requirePermission('review.coordinate');

  router.get('/rules', requirePermission(...REVIEWERS, 'review.coordinate', 'review.audit'), wrap(async (_req, res) => {
    res.json(await store.all());
  }));

  const save = (id) => wrap(async (req, res) => {
    const b = parse(req.body);
    const ruleId = id ? idOf(req.params.id) : null;
    const saved = await tx(async (c) => {
      const before = ruleId ? await store.lock(c, ruleId) : null;
      if (ruleId && !before) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy quy tắc.');
      let newId = ruleId;
      if (ruleId) await store.update(c, ruleId, b, req.user.id);
      else newId = await store.insert(c, b, req.user.id);
      await audit(c, req.user.id, ruleId ? 'REVIEW_RULE_UPDATE' : 'REVIEW_RULE_CREATE', 'review_rule', newId, before, b);
      return newId;
    }).catch((e) => { throw duplicate(e); });
    res.status(id ? 200 : 201).json({ id: saved });
  });
  router.post('/rules', coordinate, save(false));
  router.put('/rules/:id', coordinate, save(true));

  router.delete('/rules/:id', coordinate, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    await tx(async (c) => {
      const before = await store.lock(c, id);
      if (!before) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy quy tắc.');
      await store.remove(c, id);
      await audit(c, req.user.id, 'REVIEW_RULE_DELETE', 'review_rule', id, before, null);
    });
    res.json({ ok: true });
  }));

  // Người rà soát đặt lại loại hợp đồng; người gửi chọn sai thì không né được quy tắc.
  router.put('/cases/:id/contract-kind', requirePermission(...SETTERS), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const { kind } = z.object({ kind: z.enum(KIND_CODES).nullable() }).parse(req.body);
    await queries.visibleFiles(req.user, id);
    await tx(async (c) => {
      const kase = await repo.lockCase(c, id);
      if (!CONTRACT_DOCS.includes(kase.docType) || !OPEN_STATUSES.includes(kase.status)) {
        throw new HttpError(409, 'BAD_STATE', 'Chỉ đổi loại hợp đồng khi hồ sơ hợp đồng còn mở.');
      }
      await c.query('UPDATE review_cases SET contract_kind = $2, contract_kind_by = $3, updated_at = now() WHERE id = $1', [id, kind, req.user.id]);
      await repo.log(c, req.user.id, 'CHANGE_KIND', id, { from: kase.contractKind, to: kind });
    });
    res.json({ ok: true });
  }));

  // Áp quy tắc lên các tệp Word cần rà soát của vòng hiện tại.
  router.get('/cases/:id/rules', requirePermission(...REVIEWERS, 'review.coordinate', 'review.audit'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const files = await queries.visibleFiles(req.user, id);
    const kase = await repo.getCase(pool, id);
    const lines = [];
    const read = [];
    const unread = [];
    // Tệp không đọc được phải nêu tên, để không tưởng nhầm là đã kiểm.
    for (const f of fileSet(files, kase.round)) {
      let own = null;
      if (!f.related && /\.docx$/i.test(f.name)) {
        // Một tệp hỏng không làm hỏng cả lượt kiểm.
        own = await getObject(f.objectKey)
          .then((b) => docxLines(b) && [...docxLines(b), ...(docxLines(b, 'word/footnotes.xml') || [])])
          .catch(() => null);
      }
      if (own) { lines.push(...own); read.push(f.name); } else unread.push(f.name);
    }
    res.json({
      files: read, unread,
      kinds: CONTRACT_DOCS.includes(kase.docType) ? CONTRACT_KINDS : [],
      kind: kase.contractKind,
      kindByRequester: Boolean(kase.contractKind) && kase.contractKindBy === kase.requesterId,
      canSetKind: OPEN_STATUSES.includes(kase.status) && req.user.permissions.some((x) => SETTERS.includes(x)),
      results: checkDocument(await store.active(), kase.docType, lines, kase.contractKind),
    });
  }));
}

module.exports = { registerRuleRoutes };
