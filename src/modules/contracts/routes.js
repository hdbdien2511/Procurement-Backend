// Theo dõi hợp đồng sau ký: báo cáo và khai báo hiệu lực, bảo lãnh, đợt thanh toán.
const express = require('express');
const { z } = require('zod');
const { authenticate, requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool, tx } = require('../../shared/db');
const { HttpError, h } = require('../../shared/http');
const store = require('./store');
const { buildReport } = require('./report');
const { EDIT, VIEW } = require('./access');
const { MAX_ROWS, parseImport } = require('./import-rules');
const { body } = require('./validate');
const { annualReview } = require('./renewal');
const { APPROVE, decide, saveWithHistory } = require('./corrections');
const { problem } = require('./checks');

const todayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

const divisionList = async (c) => (await c.query('SELECT code, name FROM public_divisions WHERE active ORDER BY code')).rows;

// Bên nào người dùng được ghi ý kiến rà soát.
const sidesOf = (user) => [
  ...(user.permissions.includes('review.confirm_contract') || (user.permissions.includes('review.finance') && user.roles.includes('FAD_ACCOUNTANT')) ? ['FAD'] : []),
  ...(user.permissions.includes('review.legal') ? ['LEGAL'] : []),
];

const contractsRouter = express.Router();
contractsRouter.use(authenticate);

contractsRouter.get('/', requirePermission(...VIEW), h(async (req, res) => {
  const [records, milestones, cases] = [await store.records(), await store.milestones(), await store.cases()];
  res.json({
    ...buildReport({
      records, milestones, cases, today: todayVN(), corrections: await store.corrections(), reviews: await store.annualReviews(), unreadable: await store.unreadableCases(),
      costCodes: (await pool.query('SELECT code FROM public_cost_codes')).rows.map((r) => r.code),
    }),
    reviewSides: sidesOf(req.user),
    corrections: await store.corrections(),
    canApprove: req.user.permissions.includes(APPROVE),
    userId: req.user.id,
    canEdit: req.user.permissions.some((p) => EDIT.includes(p)),
    divisions: await divisionList(pool),
  });
}));

const write = h(async (req, res) => {
  const id = req.params.id ? z.coerce.number().int().positive().parse(req.params.id) : null;
  const data = body.parse(req.body);
  const error = problem(data, id);
  if (error) throw new HttpError(400, 'VALIDATION', error);
  const saved = await tx(async (c) => {
    const result = await saveWithHistory(c, id, data, req.user);
    if (!result) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng.');
    await audit(c, req.user.id, id ? 'CONTRACT_UPDATE' : 'CONTRACT_CREATE', 'contract_record', result.id, null, data);
    return result;
  });
  res.json(saved);
});

const importBody = z.object({
  rows: z.array(z.array(z.union([z.string().max(2000), z.number(), z.null()])).max(60)).min(1).max(MAX_ROWS + 100),
  dryRun: z.boolean().default(true),
});

// Xem trước (dryRun) rồi mới nạp; hợp đồng lỗi hoặc đã có thì bỏ qua.
contractsRouter.post('/import', requirePermission(...EDIT), h(async (req, res) => {
  const { rows, dryRun } = importBody.parse(req.body);
  const results = await tx(async (c) => {
    let parsed;
    try {
      parsed = parseImport(rows, { divisions: await divisionList(c), existing: await store.records(c) });
    } catch (e) {
      throw new HttpError(400, 'VALIDATION', e.message);
    }
    if (dryRun) return parsed.results;
    const ids = new Map();
    for (const { data, parentNumber, parentId } of parsed.ready) {
      const parent = parentId || (parentNumber ? ids.get(parentNumber.trim().toLowerCase()) : null);
      const record = body.parse({ ...data, caseId: null, parentId: parent || null });
      const id = await store.save(c, null, record, req.user.id);
      ids.set(data.number.toLowerCase(), id);
      await audit(c, req.user.id, 'CONTRACT_IMPORT', 'contract_record', id, null, data);
    }
    return parsed.results;
  });
  res.json({ results });
}));

const annualBody = z.object({
  side: z.enum(['FAD', 'LEGAL']),
  decision: z.enum(['KEEP', 'RENEGOTIATE', 'TERMINATE']),
  note: z.string().trim().max(2000).default(''),
});

contractsRouter.post('/:id/annual-review', requirePermission(...VIEW), h(async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { side, decision, note } = annualBody.parse(req.body);
  if (!sidesOf(req.user).includes(side)) throw new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền ghi ý kiến cho bên này.');
  if (decision !== 'KEEP' && !note) throw new HttpError(400, 'VALIDATION', 'Nhập lý do khi đề nghị đàm phán lại hoặc không gia hạn.');
  await tx(async (c) => {
    const record = (await store.records(c)).find((r) => r.id === id);
    const review = record && annualReview(record, (await store.annualReviews(c)).filter((x) => x.recordId === id), todayVN());
    if (!review) throw new HttpError(409, 'INVALID_STATE', 'Hợp đồng không thuộc diện rà soát tự gia hạn.');
    if (review.status === 'NOT_YET') throw new HttpError(409, 'INVALID_STATE', 'Chưa đến kỳ rà soát của hợp đồng này.');
    await store.saveAnnualReview(c, id, review.cycle, side, decision, note || null, req.user.id);
    await audit(c, req.user.id, 'CONTRACT_ANNUAL_REVIEW', 'contract_record', id, null, { cycle: review.cycle, side, decision, note });
  });
  res.json({ ok: true });
}));

const decisionBody = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(500).default('') });

contractsRouter.post('/corrections/:id/decision', requirePermission(APPROVE), h(async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const { decision, note } = decisionBody.parse(req.body);
  if (decision === 'REJECT' && !note) throw new HttpError(400, 'VALIDATION', 'Nhập lý do từ chối.');
  await tx(async (c) => {
    const done = await decide(c, req.user, id, decision, note);
    await audit(c, req.user.id, 'CONTRACT_CORRECTION_DECIDE', 'contract_record', done.recordId, null, { field: done.field, decision, note });
  });
  res.json({ ok: true });
}));

contractsRouter.post('/', requirePermission(...EDIT), write);
contractsRouter.put('/:id', requirePermission(...EDIT), write);

module.exports = { contractsRouter };
