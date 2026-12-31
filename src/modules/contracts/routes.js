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
const { problem } = require('./checks');

const todayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

const divisionList = async (c) => (await c.query('SELECT code, name FROM public_divisions WHERE active ORDER BY code')).rows;

const contractsRouter = express.Router();
contractsRouter.use(authenticate);

contractsRouter.get('/', requirePermission(...VIEW), h(async (req, res) => {
  const [records, milestones, cases] = [await store.records(), await store.milestones(), await store.cases()];
  res.json({
    ...buildReport({ records, milestones, cases, today: todayVN() }),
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
    const result = await store.save(c, id, data, req.user.id);
    if (!result) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng.');
    await audit(c, req.user.id, id ? 'CONTRACT_UPDATE' : 'CONTRACT_CREATE', 'contract_record', result, null, data);
    return result;
  });
  res.json({ id: saved });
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

contractsRouter.post('/', requirePermission(...EDIT), write);
contractsRouter.put('/:id', requirePermission(...EDIT), write);

module.exports = { contractsRouter };
