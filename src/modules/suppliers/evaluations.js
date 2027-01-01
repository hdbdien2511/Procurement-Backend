// Đợt đánh giá NCC: mở đợt, mời người chấm, chấm điểm, chốt và trình duyệt.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, can, requirePermission, businessUsers } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { advance, blockReason, assertCanDecide, startFlow, describeFlow, history, record } = require('../workflow/index');
const { listExtra } = require('./criteria');
const { missingRaterNote, points, result, snapshot, validateExtra, validateScores } = require('./scoring');

const evaluationsRouter = Router();
evaluationsRouter.use(authenticate);

// Người được mời không cần quyền riêng, nhưng tài khoản quản trị không tham gia nghiệp vụ.
function requireBusiness(req, _res, next) {
  if (req.user && !req.user.isSystem) return next();
  return next(new HttpError(403, 'FORBIDDEN_ROLE', 'Tài khoản quản trị không tham gia đánh giá.'));
}
const canSeeAll = (user) => can(user, 'supplier_evaluation.view') || can(user, 'supplier_eval.manage');
function requireParticipant(req, res, next) {
  if (req.user && can(req.user, 'supplier_evaluation.view')) return next();
  return requireBusiness(req, res, next);
}

const idOf = (req) => z.coerce.number().int().parse(req.params.id);
const notFound = () => new HttpError(404, 'NOT_FOUND', 'Không tìm thấy đợt đánh giá.');

const SELECT = `SELECT e.id, e.supplier_id AS "supplierId", s.legal_name AS "supplierName", g.name AS "groupName",
    e.year, e.type, e.criteria, e.status, e.score::float8 AS score, e.rank, e.flow, e.step_index AS "stepIndex",
    e.created_by AS "createdBy", e.submitted_by AS "submittedBy", e.decision_comment AS "decisionComment", e.submit_note AS "submitNote",
    cu.full_name AS "createdByName",
    e.fad_document AS "fadDocument", e.fad_credit AS "fadCredit", e.fad_note AS "fadNote", e.fad_by AS "fadBy",
    (SELECT count(*)::int FROM evaluation_raters WHERE evaluation_id = e.id) AS "raterCount",
    (SELECT count(*)::int FROM evaluation_raters WHERE evaluation_id = e.id AND submitted_at IS NOT NULL) AS "submittedCount",
    r.user_id IS NOT NULL AS invited, r.submitted_at IS NOT NULL AS "mySubmitted"
  FROM supplier_evaluations e
  JOIN suppliers s ON s.id = e.supplier_id
  JOIN supplier_groups g ON g.id = s.group_id
  JOIN public_users cu ON cu.id = e.created_by
  LEFT JOIN evaluation_raters r ON r.evaluation_id = e.id AND r.user_id = $1`;

// Người lập, người trình và người chấm phần FAD không được duyệt (BR-01).
const creators = (e) => [e.createdBy, e.submittedBy, e.fadBy].filter((x) => x !== null);

const dto = (e, user) => ({
  ...e,
  canDecide: e.status === 'PENDING' && !blockReason(e.flow, e.stepIndex, user, {
    creatorIds: creators(e), type: 'supplier_evaluation',
  }),
  canScore: e.status === 'OPEN' && e.invited && !e.mySubmitted && !user.isSystem,
});

async function addRaters(c, evaluationId, ids) {
  const allowed = new Set((await businessUsers(c)).map((u) => u.id));
  for (const userId of new Set(ids)) {
    if (!allowed.has(userId)) throw new HttpError(400, 'BAD_RATER', `Tài khoản #${userId} không được mời chấm.`);
    await c.query('INSERT INTO evaluation_raters (evaluation_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [
      evaluationId, userId,
    ]);
  }
}

async function lockEvaluation(c, id) {
  const r = await c.query('SELECT * FROM supplier_evaluations WHERE id = $1 FOR UPDATE', [id]);
  if (!r.rows[0]) throw notFound();
  return r.rows[0];
}

evaluationsRouter.get(
  '/',
  requireParticipant,
  h(async (req, res) => {
    const user = req.user;
    const where = canSeeAll(user) ? '' : 'WHERE r.user_id IS NOT NULL';
    const r = await pool.query(`${SELECT} ${where} ORDER BY e.year DESC, e.id DESC LIMIT 500`, [user.id]);
    res.json(r.rows.map((e) => dto(e, user)));
  }),
);

// Dữ liệu cho form mở đợt.
evaluationsRouter.get(
  '/options',
  requirePermission('supplier_eval.manage'),
  h(async (_req, res) => {
    const suppliers = await pool.query(
      `SELECT id, legal_name AS "legalName", group_id AS "groupId", approval_type AS "approvalType"
       FROM suppliers WHERE status NOT IN ('REJECTED','CANCELLED') ORDER BY legal_name`,
    );
    res.json({ suppliers: suppliers.rows, users: await businessUsers(pool) });
  }),
);

evaluationsRouter.get(
  '/:id',
  requireParticipant,
  h(async (req, res) => {
    const user = req.user;
    const id = idOf(req);
    const e = (await pool.query(`${SELECT} WHERE e.id = $2`, [user.id, id])).rows[0];
    if (!e || (!canSeeAll(user) && !e.invited)) throw notFound();
    const sheets = (await pool.query(
      `SELECT r.user_id AS "userId", u.full_name AS "fullName", r.scores, r.comment, r.submitted_at AS "submittedAt"
       FROM evaluation_raters r JOIN public_users u ON u.id = r.user_id WHERE r.evaluation_id = $1 ORDER BY u.full_name`,
      [id],
    )).rows;
    const mine = sheets.find((s) => s.userId === user.id) || null;
    // Đang mở đợt thì không ai thấy điểm của người khác, để mỗi người chấm độc lập.
    const reveal = e.status !== 'OPEN' && canSeeAll(user);
    const raters = canSeeAll(user)
      ? sheets.map((s) => ({
        userId: s.userId, fullName: s.fullName, submittedAt: s.submittedAt,
        scores: reveal && s.submittedAt ? s.scores : null,
        comment: reveal && s.submittedAt ? s.comment : null,
        score: reveal && s.submittedAt ? points(e.criteria, s.scores) / 100 : null,
      }))
      : [];
    const approvals = await history(pool, 'supplier_evaluation', id);
    res.json({
      ...dto(e, user), raters, approvals,
      mine: mine && { scores: mine.scores, comment: mine.comment, submittedAt: mine.submittedAt },
    });
  }),
);

evaluationsRouter.get(
  '/:id/route',
  requireParticipant,
  h(async (req, res) => {
    const id = idOf(req);
    const e = (await pool.query(`${SELECT} WHERE e.id = $2`, [req.user.id, id])).rows[0];
    if (!e || (!canSeeAll(req.user) && !e.invited)) throw notFound();
    const preview = e.status === 'OPEN';
    const flow = preview ? await startFlow(pool, 'supplier_evaluation', 0) : e.flow;
    const steps = await describeFlow(pool, flow, {
      status: e.status, stepIndex: preview ? 0 : e.stepIndex, creatorIds: creators(e), user: req.user, type: 'supplier_evaluation',
    });
    res.json({ preview, problem: null, status: e.status, steps });
  }),
);

evaluationsRouter.post(
  '/',
  requirePermission('supplier_eval.manage'),
  h(async (req, res) => {
    const b = z
      .object({
        supplierId: z.number().int(),
        year: z.number().int().min(2000).max(2100),
        type: z.enum(['ANNUAL', 'AD_HOC']),
        raterIds: z.array(z.number().int()).min(1),
      })
      .parse(req.body);
    const id = await tx(async (c) => {
      const s = (await c.query('SELECT group_id, status FROM suppliers WHERE id = $1 FOR UPDATE', [b.supplierId])).rows[0];
      if (!s || ['REJECTED', 'CANCELLED'].includes(s.status)) {
        throw new HttpError(422, 'BAD_SUPPLIER', 'Nhà cung cấp không tồn tại, đã bị từ chối hoặc đã hủy.');
      }
      const extra = await listExtra(c, s.group_id, b.year);
      if (validateExtra(extra)) {
        throw new HttpError(422, 'NO_CRITERIA', `Nhóm của NCC chưa có tiêu chí mở rộng năm ${b.year}.`);
      }
      const clash = await c.query(
        `SELECT id FROM supplier_evaluations WHERE supplier_id = $1
         AND (status IN ('OPEN','PENDING') OR ($3 = 'ANNUAL' AND type = 'ANNUAL' AND year = $2 AND status = 'APPROVED'))`,
        [b.supplierId, b.year, b.type],
      );
      if (clash.rows[0]) throw new HttpError(409, 'DUPLICATE', `NCC đã có đợt đánh giá #${clash.rows[0].id}.`);
      const criteria = snapshot(extra);
      const r = await c.query(
        `INSERT INTO supplier_evaluations (supplier_id, year, type, criteria, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [b.supplierId, b.year, b.type, JSON.stringify(criteria), req.user.id],
      );
      await addRaters(c, r.rows[0].id, b.raterIds);
      await audit(c, req.user.id, 'EVAL_CREATE', 'supplier_evaluation', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

evaluationsRouter.post(
  '/:id/raters',
  requirePermission('supplier_eval.manage'),
  h(async (req, res) => {
    const id = idOf(req);
    const b = z.object({ raterIds: z.array(z.number().int()).min(1) }).parse(req.body);
    await tx(async (c) => {
      const e = await lockEvaluation(c, id);
      if (e.status !== 'OPEN') throw new HttpError(409, 'BAD_STATE', 'Đợt đánh giá đã chốt.');
      await addRaters(c, id, b.raterIds);
      await audit(c, req.user.id, 'EVAL_INVITE', 'supplier_evaluation', id, null, b);
    });
    res.json({ ok: true });
  }),
);

evaluationsRouter.put(
  '/:id/my-score',
  requireBusiness,
  h(async (req, res) => {
    const user = req.user;
    const id = idOf(req);
    const b = z
      .object({
        scores: z.record(z.string(), z.number().int().min(1).max(10)),
        comment: z.string().max(1000).nullish(),
        submit: z.boolean(),
      })
      .parse(req.body);
    await tx(async (c) => {
      const e = await lockEvaluation(c, id);
      const mine = (await c.query(
        'SELECT submitted_at FROM evaluation_raters WHERE evaluation_id = $1 AND user_id = $2',
        [id, user.id],
      )).rows[0];
      if (!mine) throw new HttpError(403, 'NOT_INVITED', 'Bạn không được mời chấm đợt này.');
      if (e.status !== 'OPEN') throw new HttpError(409, 'BAD_STATE', 'Đợt đánh giá đã chốt.');
      if (mine.submitted_at) throw new HttpError(409, 'LOCKED', 'Phiếu đã nộp, không sửa được.');
      if (b.submit) {
        const error = validateScores(e.criteria, b.scores);
        if (error) throw new HttpError(400, 'BAD_SCORES', error);
      }
      await c.query(
        `UPDATE evaluation_raters SET scores = $3, comment = $4, submitted_at = CASE WHEN $5 THEN now() END
         WHERE evaluation_id = $1 AND user_id = $2`,
        [id, user.id, JSON.stringify(b.scores), b.comment || null, b.submit],
      );
      if (b.submit) await audit(c, user.id, 'EVAL_SCORE', 'supplier_evaluation', id, null, { scores: b.scores });
    });
    res.json({ ok: true });
  }),
);

evaluationsRouter.put(
  '/:id/fad-score',
  requirePermission('supplier_eval.fad'),
  h(async (req, res) => {
    const id = idOf(req);
    const score = z.number().int().min(1).max(10);
    const b = z.object({ document: score, credit: score, note: z.string().max(1000).nullish() }).parse(req.body);
    await tx(async (c) => {
      const e = await lockEvaluation(c, id);
      if (e.status !== 'OPEN') throw new HttpError(409, 'BAD_STATE', 'Đợt đánh giá đã chốt.');
      await c.query(
        `UPDATE supplier_evaluations SET fad_document = $2, fad_credit = $3, fad_note = $4, fad_by = $5, fad_at = now()
         WHERE id = $1`,
        [id, b.document, b.credit, b.note || null, req.user.id],
      );
      await audit(c, req.user.id, 'EVAL_FAD_SCORE', 'supplier_evaluation', id,
        { document: e.fad_document, credit: e.fad_credit }, b);
    });
    res.json({ ok: true });
  }),
);

evaluationsRouter.post(
  '/:id/submit',
  requirePermission('supplier_eval.manage'),
  h(async (req, res) => {
    const id = idOf(req);
    const { reason } = z.object({ reason: z.string().max(1000).nullish() }).parse(req.body || {});
    const out = await tx(async (c) => {
      const e = await lockEvaluation(c, id);
      if (e.status !== 'OPEN') throw new HttpError(409, 'BAD_STATE', 'Đợt đánh giá đã chốt.');
      const sheets = await c.query(
        'SELECT scores FROM evaluation_raters WHERE evaluation_id = $1 AND submitted_at IS NOT NULL',
        [id],
      );
      if (!e.fad_document || !e.fad_credit) {
        throw new HttpError(422, 'NO_FAD_SCORE', 'FAD chưa chấm phần chứng từ thanh toán và công nợ.');
      }
      const fad = { document: e.fad_document, credit: e.fad_credit };
      const total = result(e.criteria, sheets.rows.map((x) => x.scores), fad);
      if (!total) throw new HttpError(422, 'NO_SCORES', 'Chưa có ai nộp phiếu chấm.');
      const invited = (await c.query('SELECT count(*)::int AS n FROM evaluation_raters WHERE evaluation_id = $1', [id])).rows[0].n;
      const gap = missingRaterNote(invited, sheets.rows.length, reason);
      if (gap.error) throw new HttpError(400, 'REASON_REQUIRED', gap.error);
      const flow = await startFlow(c, 'supplier_evaluation', 0);
      await c.query(
        `UPDATE supplier_evaluations SET status = 'PENDING', score = $2, rank = $3, flow = $4, step_index = 0,
           submitted_by = $5, submitted_at = now(), submit_note = $6 WHERE id = $1`,
        [id, total.score, total.rank, JSON.stringify(flow), req.user.id, gap.note],
      );
      await audit(c, req.user.id, 'EVAL_SUBMIT', 'supplier_evaluation', id, { status: e.status }, { ...total, flow, note: gap.note });
      return total;
    });
    res.json(out);
  }),
);

evaluationsRouter.post(
  '/:id/decision',
  requirePermission('supplier_evaluation.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = idOf(req);
    const b = z.object({ decision: z.enum(['APPROVE', 'REJECT']), comment: z.string().max(1000).nullish() }).parse(req.body);
    if (b.decision === 'REJECT' && !(b.comment && b.comment.trim())) {
      throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi từ chối.');
    }
    const status = await tx(async (c) => {
      const e = await lockEvaluation(c, id);
      if (e.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Đợt đánh giá không ở trạng thái chờ duyệt.');
      const onBehalfOf = assertCanDecide(e.flow, e.step_index, user, {
        creatorIds: [e.created_by, e.submitted_by, e.fad_by], type: 'supplier_evaluation',
      });
      const current = e.flow[e.step_index];
      const moved = advance(e.flow, e.step_index, user.id, onBehalfOf);
      let next = 'REJECTED';
      if (b.decision === 'APPROVE') next = moved.done ? 'APPROVED' : 'PENDING';
      const final = next !== 'PENDING';
      await c.query(
        `UPDATE supplier_evaluations SET status = $2, flow = $3, step_index = $4,
           decided_by = CASE WHEN $6 THEN $5::int END, decided_at = CASE WHEN $6 THEN now() END,
           decision_comment = $7 WHERE id = $1`,
        [
          id, next, JSON.stringify(b.decision === 'APPROVE' ? moved.flow : e.flow),
          b.decision === 'APPROVE' ? moved.stepIndex : e.step_index, user.id, final, b.comment || null,
        ],
      );
      await record(c, {
        type: 'supplier_evaluation', id, step: current.role, actorId: user.id, decision: b.decision,
        comment: b.comment || null, onBehalfOf, kind: current.kind || null,
      });
      await audit(c, user.id, `EVAL_${b.decision}`, 'supplier_evaluation', id, { status: e.status }, { status: next });
      return next;
    });
    res.json({ status });
  }),
);

module.exports = { evaluationsRouter };
