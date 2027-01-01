// Yêu cầu mua sắm: mọi người trong Phòng ban lập từ dòng ngân sách, giữ chỗ ngay khi lập.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { activeLines, lineInfo, release, reserve } = require('../budget/index');
const { authenticate, requirePermission, viewDivisions } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { contractUsable, routeOf } = require('./rules');

const requestsRouter = Router();
requestsRouter.use(authenticate);

const thisYear = () => new Date(Date.now() + 7 * 3600000).getUTCFullYear();

async function settings(c) {
  const r = await c.query(
    'SELECT proposal_threshold::float8 AS threshold, recurring_codes AS "recurringCodes" FROM purchase_settings WHERE id = 1',
  );
  return r.rows[0];
}

// Hợp đồng còn chi được của các Phòng ban.
async function usableContracts(c, divisions) {
  const r = await c.query(
    `SELECT id, number, title, supplier_name AS "supplierName", division, auto_renew AS "autoRenew",
            to_char(end_date, 'YYYY-MM-DD') AS "endDate"
     FROM public_contracts WHERE division = ANY($1) ORDER BY number`,
    [divisions],
  );
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  return r.rows.filter((x) => contractUsable(x, today));
}

// Tài khoản quản trị hệ thống không lập đề nghị chi; ADMIN chỉ xem và hủy hồ sơ lỗi.
const guard = (ok) => (req, _res, next) =>
  next(ok(req.user) ? undefined : new HttpError(403, 'FORBIDDEN', 'Bạn không có quyền với chức năng này.'));
const viewer = guard((u) => !u.isSystem || u.readAll);
const member = guard((u) => !u.isSystem);
const canceller = guard((u) => !u.isSystem || u.permissions.includes('record.cancel'));

// Dữ liệu cho màn lập yêu cầu: dòng ngân sách và hợp đồng của Phòng ban mình, ngưỡng đang áp dụng.
requestsRouter.get(
  '/options',
  viewer,
  h(async (req, res) => {
    const own = req.user.divisions;
    res.json({
      lines: own.length ? await activeLines(pool, own, thisYear()) : [],
      contracts: own.length ? await usableContracts(pool, own) : [],
      settings: await settings(pool),
    });
  }),
);

requestsRouter.get(
  '/',
  viewer,
  h(async (req, res) => {
    const scope = viewDivisions(req.user);
    const r = await pool.query(
      `SELECT r.id, r.code, r.division, r.year, r.cost_code AS "costCode", r.title, r.description,
              r.amount::float8 AS amount, to_char(r.needed_date, 'YYYY-MM-DD') AS "neededDate", r.route,
              r.contract_number AS "contractNumber", r.status, r.created_by AS "createdBy", r.created_at AS "createdAt",
              r.cancel_reason AS "cancelReason", u.full_name AS "createdName"
       FROM purchase_requests r LEFT JOIN public_users u ON u.id = r.created_by
       ${scope ? 'WHERE r.division = ANY($1)' : ''}
       ORDER BY r.id DESC LIMIT 1000`,
      scope ? [scope] : [],
    );
    const admin = req.user.permissions.includes('record.cancel');
    res.json(r.rows.map((x) => ({ ...x, canCancel: x.status === 'OPEN' && (admin || x.createdBy === req.user.id) })));
  }),
);

const createSchema = z.object({
  lineId: z.number().int(),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).nullish(),
  amount: z.number().min(1).max(1e15),
  neededDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  contractId: z.number().int().nullish(),
});

// Mọi người thuộc Phòng ban của dòng ngân sách đều lập được (chủ dự án, 2027-01-01).
requestsRouter.post(
  '/',
  member,
  h(async (req, res) => {
    const user = req.user;
    const b = createSchema.parse(req.body);
    const out = await tx(async (c) => {
      const line = await lineInfo(c, b.lineId);
      if (!line) throw new HttpError(404, 'LINE_NOT_FOUND', 'Không tìm thấy dòng ngân sách.');
      if (!user.divisions.includes(line.division)) {
        throw new HttpError(403, 'FORBIDDEN_SCOPE', 'Chỉ người của Phòng ban này mới đề nghị chi được.');
      }
      if (line.year < thisYear()) throw new HttpError(409, 'HOLD_OLD_YEAR', `Không đề nghị chi trên ngân sách năm ${line.year} đã qua.`);
      let contract = null;
      if (b.contractId) {
        contract = (await usableContracts(c, [line.division])).find((x) => x.id === b.contractId);
        if (!contract) throw new HttpError(409, 'CONTRACT_NOT_USABLE', 'Hợp đồng không còn hiệu lực hoặc không thuộc Phòng ban này.');
      }
      const set = await settings(c);
      const route = routeOf({ amount: b.amount, costCode: line.costCode, contractId: b.contractId }, set);
      const id = (await c.query("SELECT nextval('purchase_requests_id_seq')::int AS id")).rows[0].id;
      const code = `YC-${thisYear()}-${String(id).padStart(5, '0')}`;
      await reserve(c, user.id, {
        lineId: b.lineId, amount: b.amount, refType: 'purchase_request', refId: code, note: `Giữ chỗ theo yêu cầu mua ${code}`,
      });
      await c.query(
        `INSERT INTO purchase_requests (id, code, line_id, division, year, cost_code, title, description, amount,
                                        needed_date, route, threshold, contract_id, contract_number, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [id, code, b.lineId, line.division, line.year, line.costCode, b.title, b.description || null, b.amount,
          b.neededDate || null, route, set.threshold, contract?.id || null, contract?.number || null, user.id],
      );
      await audit(c, user.id, 'CREATE', 'purchase_request', id, null, { code, route, ...b });
      return { id, code, route };
    });
    res.status(201).json(out);
  }),
);

// Hủy thì hoàn lại số đang giữ. Người lập hoặc người có quyền hủy hồ sơ lỗi.
requestsRouter.post(
  '/:id/cancel',
  canceller,
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const { reason } = z.object({ reason: z.string().trim().min(10, 'Lý do tối thiểu 10 ký tự').max(500) }).parse(req.body);
    await tx(async (c) => {
      const row = (await c.query(
        'SELECT code, line_id AS "lineId", amount::float8 AS amount, status, created_by AS "createdBy" FROM purchase_requests WHERE id = $1 FOR UPDATE',
        [id],
      )).rows[0];
      if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu mua.');
      if (row.createdBy !== user.id && !user.permissions.includes('record.cancel')) {
        throw new HttpError(403, 'FORBIDDEN', 'Chỉ người lập mới hủy được yêu cầu này.');
      }
      if (row.status !== 'OPEN') throw new HttpError(409, 'BAD_STATE', 'Yêu cầu này đã hủy.');
      await release(c, user.id, {
        lineId: row.lineId, amount: row.amount, refType: 'purchase_request', refId: row.code, note: `Hủy yêu cầu mua ${row.code}`,
      });
      await c.query(
        "UPDATE purchase_requests SET status = 'CANCELLED', cancelled_by = $2, cancelled_at = now(), cancel_reason = $3 WHERE id = $1",
        [id, user.id, reason],
      );
      await audit(c, user.id, 'CANCEL', 'purchase_request', id, null, { code: row.code, reason });
    });
    res.json({ ok: true });
  }),
);

requestsRouter.put(
  '/settings',
  requirePermission('catalog.manage'),
  h(async (req, res) => {
    const b = z
      .object({ threshold: z.number().min(1).max(1e15), recurringCodes: z.array(z.string().trim().min(1).max(50)).max(500) })
      .parse(req.body);
    await tx(async (c) => {
      const before = await settings(c);
      await c.query(
        'UPDATE purchase_settings SET proposal_threshold = $1, recurring_codes = $2, updated_by = $3, updated_at = now() WHERE id = 1',
        [b.threshold, [...new Set(b.recurringCodes)], req.user.id],
      );
      await audit(c, req.user.id, 'UPDATE', 'purchase_settings', 1, before, b);
    });
    res.json({ ok: true });
  }),
);

module.exports = { requestsRouter };
