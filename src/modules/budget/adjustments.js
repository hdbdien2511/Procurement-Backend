const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { assertDivision, authenticate, requirePermission, viewDivisions } = require('../identity/index');
const { pool, tx } = require('../../shared/db');
const { E6_MESSAGE, h, HttpError } = require('../../shared/http');
const { assertFresh } = require('../../shared/stale');
const { advance, blockReason, assertCanDecide, startFlow, describeFlow, record, isNamed, namedIds } = require('../workflow/index');
const { adjustmentLines, flowContext } = require('./context');
const { hasEnough, lockActiveLine } = require('./ledger');
const { createDivisions } = require('./scope');

const adjustmentsRouter = Router();
adjustmentsRouter.use(authenticate);

// Điều chuyển chỉ trong ngân sách của cùng một năm.
async function assertSameYear(c, ids) {
  const r = await c.query('SELECT count(DISTINCT p.year)::int AS n FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id WHERE l.id = ANY($1)', [ids]);
  if (r.rows[0].n > 1) throw new HttpError(400, 'YEAR_MISMATCH', 'Chỉ điều chuyển được giữa hai dòng của cùng một năm ngân sách.');
}

async function lineDivision(c, lineId) {
  const r = await c.query(
    `SELECT p.division FROM budget_lines l JOIN budget_plans p ON p.id = l.plan_id
     WHERE l.id = $1 AND p.status = 'ACTIVE'`,
    [lineId],
  );
  if (!r.rows[0]) throw new HttpError(404, 'LINE_NOT_ACTIVE', 'Dòng ngân sách không tồn tại hoặc chưa đang hiệu lực.');
  return r.rows[0].division;
}

// Ngân sách không chuyển từ Phòng ban này sang Phòng ban khác, kể cả với vai trò xem toàn công ty.
async function assertSameDivision(c, sourceId, targetId) {
  if (await lineDivision(c, sourceId) !== await lineDivision(c, targetId)) {
    throw new HttpError(409, 'DIVISION_MISMATCH', 'Không được chuyển ngân sách giữa hai Phòng ban. Chỉ điều chuyển trong cùng một Phòng ban.');
  }
}

const createSchema = z.object({
  type: z.enum(['SUPPLEMENT', 'TRANSFER', 'ADJUST']),
  sourceLineId: z.number().int().nullish(),
  targetLineId: z.number().int().nullish(),
  amount: z.number().min(0.01).max(1e15),
  reason: z.string().trim().min(1).max(1000),
});

adjustmentsRouter.post(
  '/',
  requirePermission('budget_adjustment.create'),
  h(async (req, res) => {
    const user = req.user;
    const b = createSchema.parse(req.body);
    const src = b.sourceLineId ?? null;
    const tgt = b.targetLineId ?? null;
    const shapeOk =
      (b.type === 'SUPPLEMENT' && tgt !== null && src === null) ||
      (b.type === 'TRANSFER' && tgt !== null && src !== null && tgt !== src) ||
      (b.type === 'ADJUST' && src !== null && tgt === null);
    if (!shapeOk) throw new HttpError(400, 'VALIDATION', 'Nguồn/đích không phù hợp với loại đề nghị.');

    const id = await tx(async (c) => {
      // Mọi dòng của đề nghị, kể cả dòng đích khi điều chuyển, phải thuộc phạm vi của người lập.
      for (const lineId of [src, tgt].filter((x) => x !== null)) assertDivision(user, await lineDivision(c, lineId));
      if (src !== null && tgt !== null) await assertSameDivision(c, src, tgt);
      if (src !== null) {
        const bal = await hasEnough(c, src, b.amount);
        if (!bal.ok) throw new HttpError(422, 'BUDGET_INSUFFICIENT', E6_MESSAGE);
      }
      if (src !== null && tgt !== null) {
        await assertSameYear(c, [src, tgt]);
      }
      const flow = await startFlow(c, 'budget_adjustment', await flowContext(c, {
        division: await lineDivision(c, src ?? tgt),
        amount: b.amount,
        lines: await adjustmentLines(c, [src, tgt].filter((x) => x !== null)),
        creatorIds: [user.id],
      }));
      const r = await c.query(
        `INSERT INTO budget_adjustments (type, source_line_id, target_line_id, amount, reason, created_by, flow)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [b.type, src, tgt, b.amount, b.reason, user.id, JSON.stringify(flow)],
      );
      await audit(c, user.id, 'ADJUSTMENT_CREATE', 'budget_adjustment', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

// Dòng đang hiệu lực để lập đề nghị: đúng phạm vi mà POST chấp nhận, chỉ trả trường form cần.
adjustmentsRouter.get(
  '/lines',
  requirePermission('budget_adjustment.create'),
  h(async (req, res) => {
    const r = await pool.query(
      `SELECT l.id AS "lineId", p.year, p.division, l.cost_code AS "costCode", l.cost_center AS "costCenter",
              l.project_code AS "projectCode", l.expense_type AS "expenseType",
              COALESCE(SUM(CASE WHEN g.type IN ('APPROVE','ADJUST_IN','RELEASE') THEN g.amount
                                WHEN g.type IN ('ADJUST_OUT','RESERVE','ACTUAL') THEN -g.amount END), 0)::float8 AS remaining
       FROM budget_lines l
       JOIN budget_plans p ON p.id = l.plan_id AND p.status = 'ACTIVE'
       LEFT JOIN budget_ledger g ON g.line_id = l.id
       WHERE $1::text[] IS NULL OR p.division = ANY($1)
       GROUP BY l.id, p.id
       ORDER BY p.year DESC, p.division, l.cost_code, l.cost_center`,
      [createDivisions(req.user)],
    );
    res.json(r.rows);
  }),
);

adjustmentsRouter.get(
  '/',
  requirePermission('budget_adjustment.view'),
  h(async (req, res) => {
    const user = req.user;
    const params = [];
    let where = '';
    const scope = viewDivisions(user);
    if (scope) {
      params.push(scope, namedIds(user));
      where = `WHERE sp.division = ANY($1) OR tp.division = ANY($1)
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(a.flow) s WHERE (s->>'userId')::int = ANY($2))`;
    }
    const r = await pool.query(
      `SELECT a.id, a.type, a.source_line_id AS "sourceLineId", a.target_line_id AS "targetLineId",
              a.amount::float8 AS amount, a.reason, a.status, a.created_at AS "createdAt",
              a.decision_comment AS "decisionComment", cu.full_name AS "createdByName",
              a.flow, a.step_index AS "stepIndex", a.created_by AS "createdBy",
              sp.division AS "sourceDivision", tp.division AS "targetDivision",
              sl.cost_code AS "sourceCostCode", tl.cost_code AS "targetCostCode"
       FROM budget_adjustments a
       JOIN public_users cu ON cu.id = a.created_by
       LEFT JOIN budget_lines sl ON sl.id = a.source_line_id
       LEFT JOIN budget_plans sp ON sp.id = sl.plan_id
       LEFT JOIN budget_lines tl ON tl.id = a.target_line_id
       LEFT JOIN budget_plans tp ON tp.id = tl.plan_id
       ${where}
       ORDER BY a.id DESC LIMIT 200`,
      params,
    );
    res.json(r.rows.map((a) => ({
      ...a,
      canDecide: a.status === 'PENDING' && !blockReason(a.flow, a.stepIndex, user, {
        creatorIds: [a.createdBy], division: a.sourceDivision || a.targetDivision, type: 'budget_adjustment',
      }),
    })));
  }),
);

// Quy trình dự kiến trước khi gửi đề nghị.
adjustmentsRouter.post(
  '/route-preview',
  requirePermission('budget_adjustment.create'),
  h(async (req, res) => {
    const user = req.user;
    const b = z
      .object({ sourceLineId: z.number().int().nullish(), targetLineId: z.number().int().nullish(), amount: z.number().min(0.01).max(1e15) })
      .parse(req.body);
    const ids = [b.sourceLineId, b.targetLineId].filter((x) => x != null);
    if (!ids.length) throw new HttpError(400, 'VALIDATION', 'Chưa chọn dòng ngân sách.');
    const divisions = [];
    for (const lineId of ids) divisions.push(await lineDivision(pool, lineId));
    divisions.forEach((d) => assertDivision(user, d));
    if (ids.length === 2) await assertSameDivision(pool, ids[0], ids[1]);
    const division = divisions[0];
    const flow = await startFlow(pool, 'budget_adjustment', await flowContext(pool, {
      division, amount: b.amount, lines: await adjustmentLines(pool, ids), creatorIds: [user.id],
    }));
    const steps = await describeFlow(pool, flow, { status: 'DRAFT', division, creatorIds: [user.id], user, type: 'budget_adjustment' });
    res.json({ preview: true, problem: null, status: 'DRAFT', steps });
  }),
);

adjustmentsRouter.get(
  '/:id/route',
  requirePermission('budget_adjustment.view'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const a = (await pool.query(
      `SELECT a.flow, a.step_index, a.status, a.created_by, sp.division AS source, tp.division AS target
       FROM budget_adjustments a
       LEFT JOIN budget_lines sl ON sl.id = a.source_line_id LEFT JOIN budget_plans sp ON sp.id = sl.plan_id
       LEFT JOIN budget_lines tl ON tl.id = a.target_line_id LEFT JOIN budget_plans tp ON tp.id = tl.plan_id
       WHERE a.id = $1`,
      [id],
    )).rows[0];
    if (!a) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy đề nghị.');
    const scope = viewDivisions(req.user);
    if (scope && !isNamed(a.flow, req.user) && !scope.includes(a.source) && !scope.includes(a.target)) assertDivision(req.user, a.source || a.target);
    const steps = await describeFlow(pool, a.flow, {
      status: a.status, stepIndex: a.step_index, division: a.source || a.target, creatorIds: [a.created_by], user: req.user, type: 'budget_adjustment',
    });
    res.json({ preview: false, problem: null, status: a.status, steps });
  }),
);

const decisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  comment: z.string().max(1000).nullish(),
  // Bước người duyệt đã xem; nội dung đề nghị không sửa được, chỉ bước là đổi.
  stepIndex: z.number().int().min(0),
});

adjustmentsRouter.post(
  '/:id/decision',
  requirePermission('budget_adjustment.approve'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    const b = decisionSchema.parse(req.body);
    if (b.decision === 'REJECT' && !(b.comment && b.comment.trim())) {
      throw new HttpError(400, 'COMMENT_REQUIRED', 'Cần nhập nhận xét khi từ chối.');
    }
    await tx(async (c) => {
      const r = await c.query('SELECT * FROM budget_adjustments WHERE id = $1 FOR UPDATE', [id]);
      const a = r.rows[0];
      if (!a) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy đề nghị.');
      assertFresh(b.stepIndex, a.step_index);
      if (a.status !== 'PENDING') throw new HttpError(409, 'BAD_STATE', 'Đề nghị đã được xử lý.');
      const division = await lineDivision(c, a.source_line_id ?? a.target_line_id);
      const onBehalfOf = assertCanDecide(a.flow, a.step_index, user, {
        creatorIds: [a.created_by], division, type: 'budget_adjustment',
        amount: b.decision === 'APPROVE' ? Number(a.amount) : undefined,
      });
      // Đề nghị liên Phòng ban lập từ trước: không duyệt được, vẫn từ chối được.
      if (b.decision === 'APPROVE' && a.source_line_id !== null && a.target_line_id !== null) {
        await assertSameDivision(c, a.source_line_id, a.target_line_id);
      }
      const step = a.flow[a.step_index].role;
      const moved = advance(a.flow, a.step_index, user.id, onBehalfOf);
      if (b.decision === 'APPROVE' && !moved.done) {
        await c.query('UPDATE budget_adjustments SET flow = $2, step_index = $3 WHERE id = $1', [
          id, JSON.stringify(moved.flow), moved.stepIndex,
        ]);
        await record(c, {
          type: 'budget_adjustment', id, step, actorId: user.id, decision: b.decision,
          comment: b.comment || null, onBehalfOf, kind: a.flow[a.step_index].kind || null,
        });
        await audit(c, user.id, 'ADJUSTMENT_APPROVE', 'budget_adjustment', id, { step: a.step_index }, { step: moved.stepIndex });
        return;
      }

      if (b.decision === 'APPROVE') {
        const lockIds = [a.source_line_id, a.target_line_id].filter((x) => x !== null).sort((x, y) => x - y);
        for (const lid of lockIds) await lockActiveLine(c, lid);
        await assertSameYear(c, lockIds);
        if (a.source_line_id !== null) {
          const bal = await hasEnough(c, a.source_line_id, Number(a.amount));
          if (!bal.ok) throw new HttpError(422, 'BUDGET_INSUFFICIENT', E6_MESSAGE);
          await c.query(
            `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
             VALUES ($1,'ADJUST_OUT',$2,'budget_adjustment',$3,$4,$5)`,
            [a.source_line_id, a.amount, String(id), a.reason, user.id],
          );
        }
        if (a.target_line_id !== null) {
          await c.query(
            `INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by)
             VALUES ($1,'ADJUST_IN',$2,'budget_adjustment',$3,$4,$5)`,
            [a.target_line_id, a.amount, String(id), a.reason, user.id],
          );
        }
      }
      const status = b.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
      await c.query(
        'UPDATE budget_adjustments SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4 WHERE id = $1',
        [id, status, user.id, b.comment || null],
      );
      await record(c, {
        type: 'budget_adjustment', id, step, actorId: user.id, decision: b.decision,
        comment: b.comment || null, onBehalfOf, kind: a.flow[a.step_index].kind || null,
      });
      await audit(c, user.id, `ADJUSTMENT_${b.decision}`, 'budget_adjustment', id, { status: a.status }, { status });
    });
    res.json({ ok: true });
  }),
);

module.exports = { adjustmentsRouter };
