// Giá trị của rà soát trên hợp đồng đã ký, và đề xuất quy tắc rút ra từ đó.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool, tx } = require('../../shared/db');
const { getObject } = require('../../shared/storage');
const { docxLines } = require('./compare');
const { wrap } = require('./http');
const repo = require('./repo');
const ruleStore = require('./rule-store');
const store = require('./value-store');
const { finalPairs, outcomeOf, suggest, totals } = require('./value');
const { benefitOf } = require('./negotiation');

// Mỗi lần mở chỉ tính thêm một ít để trang không treo khi còn tồn nhiều.
const BATCH = 20;

async function snapshot(item, rules) {
  const pairs = finalPairs(await repo.filesOf(pool, item.id));
  if (!pairs.length) return { total: null, note: 'Không có bản Word để so.' };
  const before = [];
  const after = [];
  for (const { base, target } of pairs) {
    const own = docxLines(await getObject(base.objectKey));
    const last = target ? docxLines(await getObject(target.objectKey)) : own;
    if (!own || !last) return { total: null, note: 'Không đọc được tệp Word.' };
    before.push(...own);
    after.push(...last);
  }
  const revised = pairs.some((p) => p.target);
  return { ...outcomeOf(before, after, rules, item.docType, item.contractKind), note: revised ? null : 'Không có bản sửa sau bản nộp đầu.' };
}

async function refresh() {
  const todo = await store.missing(BATCH);
  if (!todo.length) return 0;
  const rules = await ruleStore.active();
  for (const item of todo) {
    // Lỗi đọc kho tệp thì không lưu, lần sau tính lại.
    try {
      await store.save(item.id, await snapshot(item, rules));
    } catch (e) {
      console.error('Outcome failed for case', item.id, e.message);
    }
  }
  return store.countMissing();
}

function registerValueRoutes(router) {
  const viewers = requirePermission('review.coordinate', 'review.audit');
  const coordinate = requirePermission('review.coordinate');

  router.get('/value', viewers, wrap(async (_req, res) => {
    const pending = await refresh();
    const rows = await store.signed();
    res.json({
      pending,
      totals: totals(rows),
      parts: await store.byPart(),
      rows: rows.map(({ data, negotiation, ...r }) => ({ ...r, benefit: negotiation && benefitOf(negotiation), total: data.total, resolved: data.resolved || [], remaining: data.remaining || [], note: data.note })),
    });
  }));

  router.get('/rule-suggestions', coordinate, wrap(async (_req, res) => {
    await refresh();
    res.json(suggest(await store.signed(), await ruleStore.all(), await store.dismissed()));
  }));

  router.post('/rule-suggestions/dismiss', coordinate, wrap(async (req, res) => {
    const { key } = z.object({ key: z.string().min(1).max(300) }).parse(req.body);
    await tx(async (c) => {
      await store.dismiss(c, key, req.user.id);
      await audit(c, req.user.id, 'REVIEW_RULE_DISMISS', 'review_rule', null, null, { key });
    });
    res.json({ ok: true });
  }));
}

module.exports = { registerValueRoutes };
