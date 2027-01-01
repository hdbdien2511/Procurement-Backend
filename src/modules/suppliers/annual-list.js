// Duyệt danh sách NCC đầu năm và bổ sung trong năm: Phòng ban lập, rà soát theo luồng, Ban mua sắm biểu quyết.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const {
  assertViewDivision, assertWriteDivision, authenticate, can, requirePermission, roleHolders, viewDivisions,
} = require('../identity/index');
const { advance, assertCanDecide, blockReason, describeFlow, history, record, startFlow } = require('../workflow/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { MIN_MEMBERS, tally } = require('./list-rules');

const TYPE = 'supplier_list';
const COMMITTEE = 'BMS_COMMITTEE';

const annualListRouter = Router();
annualListRouter.use(authenticate);

const idOf = (req) => z.coerce.number().int().parse(req.params.id);
const yearSchema = z.coerce.number().int().min(2000).max(2100);
const notFound = (what) => new HttpError(404, 'NOT_FOUND', `Không tìm thấy ${what}.`);
const badState = (message) => new HttpError(409, 'BAD_STATE', message);

const SUBMISSIONS = `SELECT s.id, s.year, s.division, s.kind, s.reason, s.status, s.flow, s.step_index AS "stepIndex",
    s.package_id AS "packageId", s.decision_comment AS "decisionComment", s.created_by AS "createdBy",
    s.created_at AS "createdAt", u.full_name AS "createdByName"
  FROM supplier_list_submissions s JOIN public_users u ON u.id = s.created_by`;

const ITEMS = `SELECT i.id, i.submission_id AS "submissionId", i.supplier_id AS "supplierId", s.legal_name AS "supplierName",
    s.tax_code AS "taxCode", i.service_type AS "serviceType", i.service_detail AS "serviceDetail",
    i.supplier_status AS "supplierStatus", i.score::float8 AS score, i.rank, i.evaluation_year AS "evaluationYear",
    i.removed_at AS "removedAt", i.removed_reason AS "removedReason"
  FROM supplier_list_items i JOIN suppliers s ON s.id = i.supplier_id
  WHERE i.submission_id = ANY($1) ORDER BY i.service_type NULLS LAST, s.legal_name, i.id`;

// Danh mục hiện tại của Phòng ban, kèm cờ đã nằm trong danh sách được duyệt của năm.
const CANDIDATES = `SELECT sd.id AS "entryId", sd.supplier_id AS "supplierId", s.legal_name AS "supplierName",
    s.tax_code AS "taxCode", s.status AS "supplierStatus", sd.service_type AS "serviceType",
    sd.service_detail AS "serviceDetail", ev.score::float8 AS score, ev.rank, ev.year AS "evaluationYear",
    EXISTS (SELECT 1 FROM supplier_list_items i JOIN supplier_list_submissions x ON x.id = i.submission_id
      WHERE x.year = $1 AND x.division = sd.division AND x.status = 'APPROVED' AND i.removed_at IS NULL
        AND i.supplier_id = sd.supplier_id AND i.service_detail = sd.service_detail) AS listed
  FROM supplier_divisions sd
  JOIN suppliers s ON s.id = sd.supplier_id
  LEFT JOIN LATERAL (
    SELECT e.score, e.rank, e.year FROM supplier_evaluations e
    WHERE e.supplier_id = s.id AND e.status = 'APPROVED' ORDER BY e.year DESC, e.id DESC LIMIT 1
  ) ev ON true
  WHERE sd.division = $2 AND s.status NOT IN ('REJECTED','CANCELLED')
  ORDER BY sd.service_type NULLS LAST, s.legal_name, sd.id`;

const canDecideStep = (row, user) => row.status === 'PENDING'
  && !blockReason(row.flow, row.stepIndex, user, { creatorIds: [row.createdBy], division: row.division, type: TYPE });

const writes = (user, division) => can(user, 'supplier_list.manage') && (user.writeAll || user.divisions.includes(division));

annualListRouter.get(
  '/',
  requirePermission('supplier_list.view'),
  h(async (req, res) => {
    const user = req.user;
    const cycles = (await pool.query(`SELECT year, to_char(deadline, 'YYYY-MM-DD') AS deadline FROM supplier_list_cycles ORDER BY year DESC`)).rows;
    const year = req.query.year ? yearSchema.parse(req.query.year) : cycles[0]?.year;
    const divisions = (await pool.query(
      `SELECT code, name FROM public_divisions WHERE active AND ($1::text[] IS NULL OR code = ANY($1)) ORDER BY code`,
      [viewDivisions(user)],
    )).rows;
    const out = {
      cycles, year: year ?? null, divisions, submissions: [], packages: [],
      writeDivisions: divisions.map((d) => d.code).filter((code) => writes(user, code)),
      canPackage: can(user, 'supplier_list.package'),
      committeeSize: (await roleHolders(pool, COMMITTEE, null)).length,
      minMembers: MIN_MEMBERS,
    };
    if (!year) return res.json(out);

    const rows = (await pool.query(
      `${SUBMISSIONS} WHERE s.year = $1 AND ($2::text[] IS NULL OR s.division = ANY($2)) ORDER BY s.id DESC`,
      [year, viewDivisions(user)],
    )).rows;
    const items = (await pool.query(ITEMS, [rows.map((r) => r.id)])).rows;
    out.submissions = rows.map(({ flow, ...row }) => ({
      ...row,
      items: items.filter((i) => i.submissionId === row.id),
      stepName: row.status === 'PENDING' ? flow[row.stepIndex]?.name : null,
      canDecide: canDecideStep({ ...row, flow }, user),
      canRemove: row.status === 'APPROVED' && writes(user, row.division),
    }));

    // Gói biểu quyết chứa danh sách của nhiều Phòng ban: chỉ người trình và thành viên Ban mua sắm được xem.
    const packages = (await pool.query(
      `SELECT p.id, p.year, p.status, p.members, p.created_at AS "createdAt", p.decided_at AS "decidedAt", u.full_name AS "createdByName"
       FROM supplier_list_packages p JOIN public_users u ON u.id = p.created_by WHERE p.year = $1 ORDER BY p.id DESC`,
      [year],
    )).rows.filter((p) => out.canPackage || can(user, 'supplier_list.decide') || p.members.includes(user.id));
    if (packages.length) {
      const votes = (await pool.query(
        `SELECT package_id AS "packageId", user_id AS "userId", agree, comment, voted_at AS "votedAt"
         FROM supplier_list_votes WHERE package_id = ANY($1) ORDER BY voted_at`,
        [packages.map((p) => p.id)],
      )).rows;
      const names = new Map((await pool.query('SELECT id, full_name AS "fullName" FROM public_users')).rows.map((u) => [u.id, u.fullName]));
      const inside = (await pool.query(`${SUBMISSIONS} WHERE s.package_id = ANY($1) ORDER BY s.division`, [packages.map((p) => p.id)])).rows;
      const lines = (await pool.query(ITEMS, [inside.map((s) => s.id)])).rows;
      out.packages = packages.map(({ members, ...p }) => {
        const mine = votes.filter((v) => v.packageId === p.id);
        return {
          ...p,
          ...tally(members.length, mine),
          members: members.map((id) => {
            const vote = mine.find((v) => v.userId === id);
            return { userId: id, name: names.get(id), agree: vote ? vote.agree : null, comment: vote?.comment || null };
          }),
          submissions: inside.filter((s) => s.packageId === p.id).map((s) => ({
            id: s.id, division: s.division, kind: s.kind, reason: s.reason, items: lines.filter((i) => i.submissionId === s.id),
          })),
          canVote: p.status === 'VOTING' && can(user, 'supplier_list.decide') && members.includes(user.id)
            && !mine.some((v) => v.userId === user.id),
          canCancel: p.status === 'VOTING' && out.canPackage,
        };
      });
    }
    res.json(out);
  }),
);

annualListRouter.get(
  '/candidates',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const year = yearSchema.parse(req.query.year);
    const division = z.string().min(1).parse(req.query.division);
    assertWriteDivision(req.user, division);
    res.json((await pool.query(CANDIDATES, [year, division])).rows);
  }),
);

annualListRouter.post(
  '/cycles',
  requirePermission('supplier_list.package'),
  h(async (req, res) => {
    const b = z.object({ year: yearSchema, deadline: z.string().date() }).parse(req.body);
    await tx(async (c) => {
      await c.query(
        `INSERT INTO supplier_list_cycles (year, deadline, created_by) VALUES ($1,$2,$3)
         ON CONFLICT (year) DO UPDATE SET deadline = EXCLUDED.deadline, updated_at = now()`,
        [b.year, b.deadline, req.user.id],
      );
      await audit(c, req.user.id, 'SUPPLIER_LIST_CYCLE', 'supplier_list_cycle', b.year, null, b);
    });
    res.status(201).json({ ok: true });
  }),
);

annualListRouter.post(
  '/submissions',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const user = req.user;
    const b = z.object({
      year: yearSchema,
      division: z.string().min(1),
      kind: z.enum(['ANNUAL', 'SUPPLEMENT']),
      reason: z.string().trim().max(1000).nullish(),
      entryIds: z.array(z.number().int()).max(1000).nullish(),
    }).parse(req.body);
    assertWriteDivision(user, b.division);
    if (b.kind === 'SUPPLEMENT' && !b.reason) throw new HttpError(400, 'REASON_REQUIRED', 'Nhập lý do bổ sung NCC ngoài danh sách đầu năm.');

    const id = await tx(async (c) => {
      // Khóa theo năm và Phòng ban để hai người không trình cùng lúc.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`supplier_list:${b.year}:${b.division}`]);
      if (!(await c.query('SELECT 1 FROM supplier_list_cycles WHERE year = $1', [b.year])).rowCount) {
        throw new HttpError(409, 'NO_CYCLE', `Chưa mở kỳ duyệt danh sách NCC năm ${b.year}.`);
      }
      const existing = (await c.query('SELECT status FROM supplier_list_submissions WHERE year = $1 AND division = $2', [b.year, b.division])).rows;
      if (existing.some((s) => ['PENDING', 'REVIEWED', 'IN_PACKAGE'].includes(s.status))) {
        throw new HttpError(409, 'DUPLICATE', 'Phòng ban đang có một hồ sơ chưa xử lý xong trong năm này.');
      }
      const hasAnnual = (await c.query(
        "SELECT 1 FROM supplier_list_submissions WHERE year = $1 AND division = $2 AND kind = 'ANNUAL' AND status = 'APPROVED'",
        [b.year, b.division],
      )).rowCount > 0;
      if (b.kind === 'ANNUAL' && hasAnnual) throw badState('Danh sách năm đã được duyệt, hãy trình bổ sung.');
      if (b.kind === 'SUPPLEMENT' && !hasAnnual) throw badState('Phòng ban chưa có danh sách năm được duyệt, hãy trình danh sách năm trước.');

      const all = (await c.query(CANDIDATES, [b.year, b.division])).rows;
      const picked = all.filter((x) => (!b.entryIds || b.entryIds.includes(x.entryId)) && !(b.kind === 'SUPPLEMENT' && x.listed));
      if (b.kind === 'SUPPLEMENT' && !b.entryIds?.length) throw new HttpError(422, 'EMPTY', 'Chọn NCC cần bổ sung.');
      if (!picked.length) throw new HttpError(422, 'EMPTY', 'Không có dòng NCC nào để trình. Cập nhật danh mục NCC của Phòng ban trước.');

      const flow = await startFlow(c, TYPE, { amount: 0, division: b.division, creatorIds: [user.id] });
      const newId = (await c.query(
        `INSERT INTO supplier_list_submissions (year, division, kind, reason, flow, created_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [b.year, b.division, b.kind, b.reason || null, JSON.stringify(flow), user.id],
      )).rows[0].id;
      for (const x of picked) {
        await c.query(
          `INSERT INTO supplier_list_items (submission_id, supplier_id, service_type, service_detail, supplier_status, score, rank, evaluation_year)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [newId, x.supplierId, x.serviceType, x.serviceDetail, x.supplierStatus, x.score, x.rank, x.evaluationYear],
        );
      }
      await audit(c, user.id, 'SUPPLIER_LIST_SUBMIT', 'supplier_list', newId, null, { ...b, items: picked.length });
      return newId;
    });
    res.status(201).json({ id });
  }),
);

annualListRouter.get(
  '/submissions/:id/route',
  requirePermission('supplier_list.view'),
  h(async (req, res) => {
    const id = idOf(req);
    const row = (await pool.query(`${SUBMISSIONS} WHERE s.id = $1`, [id])).rows[0];
    if (!row) throw notFound('hồ sơ');
    assertViewDivision(req.user, row.division);
    const steps = await describeFlow(pool, row.flow, {
      // Qua các bước rà soát thì mọi bước đều đã xong, dù còn chờ Ban mua sắm.
      status: ['REVIEWED', 'IN_PACKAGE'].includes(row.status) ? 'APPROVED' : row.status,
      stepIndex: row.stepIndex, division: row.division, creatorIds: [row.createdBy], user: req.user, type: TYPE,
    });
    res.json({ preview: false, problem: null, status: row.status, steps, approvals: await history(pool, TYPE, id) });
  }),
);

annualListRouter.post(
  '/submissions/:id/decision',
  requirePermission('supplier_list.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = idOf(req);
    const b = z.object({ decision: z.enum(['APPROVE', 'RETURN']), comment: z.string().trim().max(1000).nullish() }).parse(req.body);
    if (b.decision === 'RETURN' && !b.comment) throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi trả lại.');
    const status = await tx(async (c) => {
      const row = (await c.query('SELECT * FROM supplier_list_submissions WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!row) throw notFound('hồ sơ');
      if (row.status !== 'PENDING') throw badState('Hồ sơ không ở trạng thái chờ rà soát.');
      const onBehalfOf = assertCanDecide(row.flow, row.step_index, user, {
        creatorIds: [row.created_by], division: row.division, type: TYPE,
      });
      const current = row.flow[row.step_index];
      const moved = advance(row.flow, row.step_index, user.id, onBehalfOf);
      let next = 'RETURNED';
      if (b.decision === 'APPROVE') next = moved.done ? 'REVIEWED' : 'PENDING';
      await c.query(
        'UPDATE supplier_list_submissions SET status = $2, flow = $3, step_index = $4, decision_comment = $5 WHERE id = $1',
        [
          id, next, JSON.stringify(b.decision === 'APPROVE' ? moved.flow : row.flow),
          b.decision === 'APPROVE' ? moved.stepIndex : row.step_index, b.comment || null,
        ],
      );
      await record(c, { type: TYPE, id, step: current.role, actorId: user.id, decision: b.decision, comment: b.comment || null, onBehalfOf, kind: current.kind || null });
      await audit(c, user.id, `SUPPLIER_LIST_${b.decision}`, 'supplier_list', id, { status: row.status }, { status: next });
      return next;
    });
    res.json({ status });
  }),
);

annualListRouter.post(
  '/packages',
  requirePermission('supplier_list.package'),
  h(async (req, res) => {
    const { year } = z.object({ year: yearSchema }).parse(req.body);
    const id = await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`supplier_list_package:${year}`]);
      if ((await c.query("SELECT 1 FROM supplier_list_packages WHERE year = $1 AND status = 'VOTING'", [year])).rowCount) {
        throw badState('Đang có một gói chờ Ban mua sắm biểu quyết.');
      }
      const ready = (await c.query("SELECT id FROM supplier_list_submissions WHERE year = $1 AND status = 'REVIEWED' FOR UPDATE", [year])).rows;
      if (!ready.length) throw new HttpError(422, 'EMPTY', 'Chưa có danh sách nào rà soát xong.');
      const members = await roleHolders(c, COMMITTEE, null);
      if (members.length < MIN_MEMBERS) {
        throw new HttpError(409, 'NO_APPROVER', `Ban mua sắm cần ít nhất ${MIN_MEMBERS} thành viên, hiện có ${members.length}. Nhờ quản trị gán vai trò.`);
      }
      const newId = (await c.query(
        'INSERT INTO supplier_list_packages (year, members, created_by) VALUES ($1,$2,$3) RETURNING id',
        [year, members, req.user.id],
      )).rows[0].id;
      await c.query(
        "UPDATE supplier_list_submissions SET status = 'IN_PACKAGE', package_id = $1 WHERE id = ANY($2)",
        [newId, ready.map((r) => r.id)],
      );
      await audit(c, req.user.id, 'SUPPLIER_LIST_PACKAGE', 'supplier_list_package', newId, null, { year, members, submissions: ready.map((r) => r.id) });
      return newId;
    });
    res.status(201).json({ id });
  }),
);

async function lockPackage(c, id) {
  const pack = (await c.query('SELECT * FROM supplier_list_packages WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!pack) throw notFound('gói trình');
  if (pack.status !== 'VOTING') throw badState('Gói đã chốt, không thay đổi được.');
  return pack;
}

annualListRouter.post(
  '/packages/:id/vote',
  requirePermission('supplier_list.decide'),
  h(async (req, res) => {
    const user = req.user;
    const id = idOf(req);
    const b = z.object({ agree: z.boolean(), comment: z.string().trim().max(1000).nullish() }).parse(req.body);
    if (!b.agree && !b.comment) throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập lý do khi không đồng ý.');
    const result = await tx(async (c) => {
      const pack = await lockPackage(c, id);
      if (!pack.members.includes(user.id)) throw new HttpError(403, 'NOT_MEMBER', 'Bạn không nằm trong Ban mua sắm của gói này.');
      const added = await c.query(
        'INSERT INTO supplier_list_votes (package_id, user_id, agree, comment) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [id, user.id, b.agree, b.comment || null],
      );
      if (!added.rowCount) throw new HttpError(409, 'LOCKED', 'Bạn đã biểu quyết, không đổi được.');
      const votes = (await c.query('SELECT agree, comment FROM supplier_list_votes WHERE package_id = $1', [id])).rows;
      const count = tally(pack.members.length, votes);
      await audit(c, user.id, 'SUPPLIER_LIST_VOTE', 'supplier_list_package', id, null, b);
      if (count.result) {
        await c.query('UPDATE supplier_list_packages SET status = $2, decided_at = now() WHERE id = $1', [id, count.result]);
        const next = count.result === 'APPROVED' ? 'APPROVED' : 'RETURNED';
        const note = count.result === 'APPROVED' ? null
          : `Ban mua sắm không thông qua: ${votes.filter((v) => !v.agree).map((v) => v.comment).join('; ')}`;
        await c.query('UPDATE supplier_list_submissions SET status = $2, decision_comment = $3 WHERE package_id = $1', [id, next, note]);
        await audit(c, user.id, `SUPPLIER_LIST_${count.result}`, 'supplier_list_package', id, { status: 'VOTING' }, { yes: count.yes, no: count.no });
      }
      return count.result;
    });
    res.json({ result });
  }),
);

annualListRouter.post(
  '/packages/:id/cancel',
  requirePermission('supplier_list.package'),
  h(async (req, res) => {
    const id = idOf(req);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Nhập lý do rút gói.').max(1000) }).parse(req.body);
    await tx(async (c) => {
      await lockPackage(c, id);
      await c.query("UPDATE supplier_list_packages SET status = 'CANCELLED', decided_at = now() WHERE id = $1", [id]);
      await c.query("UPDATE supplier_list_submissions SET status = 'REVIEWED', package_id = NULL WHERE package_id = $1", [id]);
      await audit(c, req.user.id, 'SUPPLIER_LIST_PACKAGE_CANCEL', 'supplier_list_package', id, null, { reason });
    });
    res.json({ ok: true });
  }),
);

// Loại NCC khỏi danh sách đã duyệt: Phòng ban quản lý tự loại, bắt buộc có lý do. Quy định chi tiết bổ sung sau.
annualListRouter.post(
  '/items/:id/remove',
  requirePermission('supplier_list.manage'),
  h(async (req, res) => {
    const id = idOf(req);
    const { reason } = z.object({ reason: z.string().trim().min(1, 'Nhập lý do loại NCC.').max(1000) }).parse(req.body);
    await tx(async (c) => {
      const row = (await c.query(
        `SELECT i.removed_at, s.division, s.status FROM supplier_list_items i
         JOIN supplier_list_submissions s ON s.id = i.submission_id WHERE i.id = $1 FOR UPDATE OF i`,
        [id],
      )).rows[0];
      if (!row) throw notFound('dòng NCC');
      assertWriteDivision(req.user, row.division);
      if (row.status !== 'APPROVED') throw badState('Chỉ loại được NCC trong danh sách đã duyệt.');
      if (row.removed_at) throw badState('NCC đã được loại trước đó.');
      await c.query('UPDATE supplier_list_items SET removed_at = now(), removed_by = $2, removed_reason = $3 WHERE id = $1', [id, req.user.id, reason]);
      await audit(c, req.user.id, 'SUPPLIER_LIST_ITEM_REMOVE', 'supplier_list_item', id, null, { reason });
    });
    res.json({ ok: true });
  }),
);

module.exports = { annualListRouter };
