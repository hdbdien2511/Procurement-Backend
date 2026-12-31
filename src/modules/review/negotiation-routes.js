// Nhập và xem kết quả đàm phán của một hồ sơ hợp đồng.
const { z } = require('zod');
const { requirePermission } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { REVIEWERS, idOf, wrap } = require('./http');
const queries = require('./queries');
const repo = require('./repo');
const { CONTRACT_DOCS } = require('./rules');
const { benefitOf, scheduleError } = require('./negotiation');
const store = require('./value-store');

const installments = z.array(z.object({
  percent: z.number().min(0).max(100), days: z.number().int().min(0).max(3650), advance: z.boolean().default(false),
})).max(12).default([]);
const months = z.number().min(0).max(600).default(0);
const money = z.number().min(0).max(1e15).default(0);

const body = z.object({
  value: money,
  rate: z.number().min(0).max(100),
  before: installments,
  after: installments,
  warrantyBefore: months,
  warrantyAfter: months,
  warrantyYearCost: money,
  holdBefore: months,
  holdAfter: months,
  holdYearFee: money,
  priceIncrease: z.number().min(0).max(100).default(0),
  note: z.string().trim().max(1000).default(''),
});

const SETTERS = [...REVIEWERS, 'review.coordinate'];

// Xem được hồ sơ mới xem được số liệu đàm phán.
async function contractOf(user, id) {
  await queries.visibleFiles(user, id);
  const kase = await repo.getCase(pool, id);
  if (!CONTRACT_DOCS.includes(kase.docType)) throw new HttpError(409, 'BAD_STATE', 'Chỉ hợp đồng và phụ lục mới ghi kết quả đàm phán.');
  return kase;
}

function registerNegotiationRoutes(router) {
  router.get('/cases/:id/negotiation', requirePermission(...SETTERS, 'review.audit'), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const kase = await contractOf(req.user, id);
    const data = await store.negotiationOf(id);
    res.json({
      data, benefit: data && benefitOf(data),
      value: kase.signedAmount ?? kase.amount, currency: kase.currency || 'VND',
      canEdit: req.user.permissions.some((p) => SETTERS.includes(p)),
    });
  }));

  router.put('/cases/:id/negotiation', requirePermission(...SETTERS), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const data = body.parse(req.body);
    const problem = scheduleError(data);
    if (problem) throw new HttpError(400, 'VALIDATION', problem);
    await contractOf(req.user, id);
    await tx(async (c) => {
      await repo.lockCase(c, id);
      await store.saveNegotiation(c, id, data, req.user.id);
      await repo.log(c, req.user.id, 'NEGOTIATION', id, data);
    });
    res.json({ benefit: benefitOf(data) });
  }));
}

module.exports = { registerNegotiationRoutes };
