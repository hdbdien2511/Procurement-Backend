// Ràng buộc dữ liệu hợp đồng, dùng chung cho khai tay và nhập từ Excel.
const { z } = require('zod');
const { isIsoDate } = require('../../shared/dates');

const text = (max) => z.string().trim().min(1).max(max);
const optional = (max) => z.string().trim().max(max).nullish().transform((v) => v || null);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isIsoDate, 'Ngày không tồn tại.');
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
  signerHsc: optional(200),
  signerPartner: optional(200),
  partyType: z.enum(['ORG', 'PERSON']).nullish().or(z.literal('').transform(() => null)),
  form: z.enum(['NGUYEN_TAC', 'TRON_GOI', 'DON_GIA', 'DICH_VU_KY', 'THUE', 'KHAC']).nullish().or(z.literal('').transform(() => null)),
  content: optional(2000),
  l8Codes: z.array(text(50)).max(30).default([]),
  l10Codes: z.array(text(50)).max(30).default([]),
  reviewedOutside: z.boolean().default(false),
  correctionReason: optional(500),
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

module.exports = { body };
