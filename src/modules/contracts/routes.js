// Theo dõi hợp đồng sau ký: báo cáo và khai báo hiệu lực, bảo lãnh, đợt thanh toán.
const express = require('express');
const { z } = require('zod');
const { authenticate, requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool, tx } = require('../../shared/db');
const { HttpError, h } = require('../../shared/http');
const store = require('./store');
const { buildReport } = require('./report');

// [ASSUMPTION] Dùng quyền sẵn có của khâu rà soát hợp đồng, không tạo quyền mới.
const VIEW = ['review.finance', 'review.legal', 'review.coordinate', 'review.audit', 'review.confirm_contract'];
const EDIT = ['review.coordinate', 'review.confirm_contract'];

const text = (max) => z.string().trim().min(1).max(max);
const optional = (max) => z.string().trim().max(max).nullish().transform((v) => v || null);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const maybeDate = date.nullish().or(z.literal('').transform(() => null));
const money = z.number().min(0).max(1e15);

const body = z.object({
  caseId: z.number().int().positive().nullish(),
  number: text(100),
  title: text(300),
  parentId: z.number().int().positive().nullish(),
  supplierName: text(200),
  division: optional(20),
  ownerName: optional(200),
  amount: money,
  currency: z.enum(['VND', 'USD', 'HKD']),
  signedDate: maybeDate,
  startDate: maybeDate,
  endDate: maybeDate,
  autoRenew: z.boolean().default(false),
  noticeDays: z.number().int().min(0).max(3650).default(0),
  guaranteeAmount: money.nullish(),
  guaranteeExpiry: maybeDate,
  warrantyEnd: maybeDate,
  state: z.enum(['ACTIVE', 'CLOSED', 'TERMINATED']).default('ACTIVE'),
  note: optional(2000),
  milestones: z.array(z.object({
    kind: z.enum(['TAM_UNG', 'THANH_TOAN', 'GIU_LAI']),
    title: text(200),
    dueDate: date,
    amount: money,
    acceptedOn: maybeDate,
    paidOn: maybeDate,
    paidAmount: money.nullish(),
  })).max(60).default([]),
});

const todayVN = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);

function check(data, id) {
  const bad = (message) => { throw new HttpError(400, 'VALIDATION', message); };
  if (data.startDate && data.endDate && data.endDate < data.startDate) bad('Ngày hết hiệu lực phải sau ngày hiệu lực.');
  if (data.parentId && data.parentId === id) bad('Hợp đồng không thể là phụ lục của chính nó.');
  for (const m of data.milestones) {
    if (m.paidOn && (m.paidAmount === null || m.paidAmount === undefined)) bad(`Đợt "${m.title}": đã có ngày trả thì nhập số tiền đã trả.`);
  }
}

const contractsRouter = express.Router();
contractsRouter.use(authenticate);

contractsRouter.get('/', requirePermission(...VIEW), h(async (req, res) => {
  const [records, milestones, cases] = [await store.records(), await store.milestones(), await store.cases()];
  res.json({
    ...buildReport({ records, milestones, cases, today: todayVN() }),
    canEdit: req.user.permissions.some((p) => EDIT.includes(p)),
    divisions: (await pool.query('SELECT code, name FROM public_divisions WHERE active ORDER BY code')).rows,
  });
}));

const write = h(async (req, res) => {
  const id = req.params.id ? z.coerce.number().int().positive().parse(req.params.id) : null;
  const data = body.parse(req.body);
  check(data, id);
  const saved = await tx(async (c) => {
    const result = await store.save(c, id, data, req.user.id);
    if (!result) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng.');
    await audit(c, req.user.id, id ? 'CONTRACT_UPDATE' : 'CONTRACT_CREATE', 'contract_record', result, null, data);
    return result;
  });
  res.json({ id: saved });
});

contractsRouter.post('/', requirePermission(...EDIT), write);
contractsRouter.put('/:id', requirePermission(...EDIT), write);

module.exports = { contractsRouter };
