const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, can, holdersOf, requirePermission } = require('../identity/index');
const { NEXT, handle, respond } = require('./feedback-flow');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const MAX_IMAGES = 4;
const MAX_BYTES = 2 * 1024 * 1024;
// Kiểm tra chữ ký file, không tin MIME do client khai. Không nhận SVG.
const SIGNATURES = {
  'image/png': (b) => b.subarray(0, 4).toString('hex') === '89504e47',
  'image/jpeg': (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff',
  'image/gif': (b) => b.subarray(0, 4).toString() === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
};

function decodeImage(url) {
  const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(url);
  const data = m && Buffer.from(m[2], 'base64');
  if (!data || data.length > MAX_BYTES || !SIGNATURES[m[1]](data)) {
    throw new HttpError(400, 'BAD_IMAGE', 'Ảnh phải là PNG, JPG, GIF hoặc WEBP và không quá 2MB.');
  }
  return { mime: m[1], data };
}

const feedbackRouter = Router();
feedbackRouter.use(authenticate);

const isAdmin = (user) => can(user, 'feedback.manage');

const SELECT = `SELECT f.id, f.title, f.description, f.page, f.severity, f.status, f.version,
    f.assignee_id AS "assigneeId", a.full_name AS "assigneeName",
    f.resolution_type AS "resolutionType", f.resolution,
    f.created_by AS "createdBy", u.full_name AS "createdByName", f.created_at AS "createdAt",
    f.updated_at AS "updatedAt", f.resolved_at AS "resolvedAt", f.closed_at AS "closedAt",
    (SELECT count(*)::int FROM feedback_images WHERE feedback_id = f.id) AS "imageCount",
    (SELECT e.actor_id FROM feedback_events e WHERE e.feedback_id = f.id AND NOT e.internal ORDER BY e.id DESC LIMIT 1) AS "lastActorId"
  FROM feedback f JOIN public_users u ON u.id = f.created_by LEFT JOIN public_users a ON a.id = f.assignee_id`;

// Việc đang chờ chính người xem.
function withAction({ lastActorId, ...row }, user) {
  const mine = row.createdBy === user.id && ['NEED_INFO', 'RESOLVED'].includes(row.status);
  const handling = isAdmin(user)
    && (row.status === 'NEW' || (row.status === 'IN_PROGRESS' && lastActorId === row.createdBy));
  return { ...row, needsMyAction: mine || handling };
}

const addEvent = (c, id, actorId, kind, { from = null, to = null, body = null, internal = false } = {}) => c.query(
  'INSERT INTO feedback_events (feedback_id, actor_id, kind, from_status, to_status, body, internal) VALUES ($1,$2,$3,$4,$5,$6,$7)',
  [id, actorId, kind, from, to, body || null, internal],
);

// Khóa bản ghi; version lệch nghĩa là người khác vừa cập nhật.
async function lock(c, id, user, version) {
  const row = (await c.query(
    `SELECT status, version, assignee_id AS "assigneeId", resolution, resolution_type AS "resolutionType",
            created_by AS "createdBy" FROM feedback WHERE id = $1 FOR UPDATE`,
    [id],
  )).rows[0];
  if (!row || (!isAdmin(user) && row.createdBy !== user.id)) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
  if (row.version !== version) throw new HttpError(409, 'VERSION_CONFLICT', 'Báo lỗi vừa được người khác cập nhật. Xem lại rồi thao tác.');
  return row;
}

// Ghi trạng thái mới cùng mốc thời gian; mở lại thì bỏ kết quả cũ (vẫn còn trong lịch sử).
const setStatus = (c, id, status) => c.query(
  `UPDATE feedback SET status = $2::text, version = version + 1, updated_at = now(),
     resolved_at = CASE WHEN $2::text = status THEN resolved_at WHEN $2::text IN ('RESOLVED','REJECTED') THEN now()
                        WHEN $2::text = 'CLOSED' THEN resolved_at END,
     closed_at = CASE WHEN $2::text = 'CLOSED' THEN COALESCE(closed_at, now()) END,
     resolution = CASE WHEN $2::text IN ('NEW','IN_PROGRESS','NEED_INFO') THEN NULL ELSE resolution END,
     resolution_type = CASE WHEN $2::text IN ('NEW','IN_PROGRESS','NEED_INFO') THEN NULL ELSE resolution_type END
   WHERE id = $1`,
  [id, status],
);

feedbackRouter.get(
  '/',
  h(async (req, res) => {
    const own = !isAdmin(req.user);
    const r = await pool.query(`${SELECT} ${own ? 'WHERE f.created_by = $1' : ''} ORDER BY f.id DESC LIMIT 500`, own ? [req.user.id] : []);
    res.json(r.rows.map((row) => withAction(row, req.user)));
  }),
);

feedbackRouter.get(
  '/:id',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const row = (await pool.query(`${SELECT} WHERE f.id = $1`, [id])).rows[0];
    if (!row || (!isAdmin(req.user) && row.createdBy !== req.user.id)) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
    const images = await pool.query('SELECT mime, data FROM feedback_images WHERE feedback_id = $1 ORDER BY id', [id]);
    const events = await pool.query(
      `SELECT e.id, e.kind, e.from_status AS "fromStatus", e.to_status AS "toStatus", e.body, e.internal,
              e.created_at AS "createdAt", u.full_name AS "actorName"
       FROM feedback_events e LEFT JOIN public_users u ON u.id = e.actor_id
       WHERE e.feedback_id = $1 AND ($2 OR NOT e.internal) ORDER BY e.id`,
      [id, isAdmin(req.user)],
    );
    res.json({
      ...withAction(row, req.user),
      images: images.rows.map((i) => `data:${i.mime};base64,${i.data.toString('base64')}`),
      events: events.rows,
      ...(isAdmin(req.user) ? { nextStatuses: NEXT[row.status], assignees: await holdersOf(pool, 'feedback.manage') } : {}),
    });
  }),
);

feedbackRouter.post(
  '/',
  h(async (req, res) => {
    const b = z
      .object({
        title: z.string().trim().min(1).max(200),
        description: z.string().trim().min(1).max(5000),
        page: z.string().max(200).nullish(),
        severity: z.enum(['LOW', 'NORMAL', 'HIGH']),
        images: z.array(z.string()).max(MAX_IMAGES, `Tối đa ${MAX_IMAGES} ảnh.`),
      })
      .parse(req.body);
    const images = b.images.map(decodeImage);
    const id = await tx(async (c) => {
      const r = await c.query(
        'INSERT INTO feedback (title, description, page, severity, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [b.title, b.description, b.page || null, b.severity, req.user.id],
      );
      for (const img of images) {
        await c.query('INSERT INTO feedback_images (feedback_id, mime, data) VALUES ($1,$2,$3)', [r.rows[0].id, img.mime, img.data]);
      }
      await addEvent(c, r.rows[0].id, req.user.id, 'CREATED', { to: 'NEW' });
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

feedbackRouter.put(
  '/:id',
  requirePermission('feedback.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = z
      .object({
        version: z.number().int(),
        status: z.enum(['NEW', 'IN_PROGRESS', 'NEED_INFO', 'RESOLVED', 'REJECTED', 'CLOSED']),
        assigneeId: z.number().int().nullable(),
        resolutionType: z.enum(['FIXED', 'GUIDED', 'DUPLICATE', 'NOT_A_BUG', 'WONT_FIX']).nullish(),
        note: z.string().max(2000).nullish(),
        internal: z.boolean(),
      })
      .parse(req.body);
    await tx(async (c) => {
      const row = await lock(c, id, req.user, b.version);
      const next = handle(row, b);
      // Bắt đầu xử lý mà chưa ai nhận thì gán cho người thao tác.
      const assigneeId = b.assigneeId ?? (next.changed ? req.user.id : null);
      const reassigned = assigneeId !== row.assigneeId;
      if (!next.changed && !reassigned && !next.note) throw new HttpError(400, 'NOTHING', 'Chưa có thay đổi nào.');
      let assignee = null;
      if (reassigned && assigneeId !== null) {
        assignee = (await holdersOf(c, 'feedback.manage')).find((x) => x.id === assigneeId);
        if (!assignee) throw new HttpError(400, 'BAD_ASSIGNEE', 'Người này không có quyền xử lý báo lỗi.');
      }
      await setStatus(c, id, next.status);
      await c.query('UPDATE feedback SET assignee_id = $2 WHERE id = $1', [id, assigneeId]);
      if (next.changed && ['RESOLVED', 'REJECTED'].includes(next.status)) {
        await c.query('UPDATE feedback SET resolution_type = $2, resolution = $3 WHERE id = $1', [id, b.resolutionType, next.note]);
      }
      if (reassigned) await addEvent(c, id, req.user.id, 'ASSIGN', { body: assignee?.fullName || 'Bỏ người xử lý' });
      if (next.changed) await addEvent(c, id, req.user.id, 'STATUS', { from: row.status, to: next.status });
      if (next.note) await addEvent(c, id, req.user.id, 'COMMENT', { body: next.note, internal: b.internal });
      await audit(c, req.user.id, 'FEEDBACK_UPDATE', 'feedback', id, { status: row.status, assigneeId: row.assigneeId }, { status: next.status, assigneeId });
    });
    res.json({ ok: true });
  }),
);

// Người gửi trao đổi, xác nhận kết quả hoặc mở lại báo lỗi của chính mình.
feedbackRouter.post(
  '/:id/actions',
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    const b = z
      .object({ version: z.number().int(), action: z.enum(['comment', 'confirm', 'reopen']), note: z.string().max(2000).nullish() })
      .parse(req.body);
    await tx(async (c) => {
      const row = await lock(c, id, req.user, b.version);
      if (row.createdBy !== req.user.id) throw new HttpError(403, 'FORBIDDEN', 'Chỉ người gửi thực hiện được thao tác này.');
      const next = respond(row, b.action, b.note);
      await setStatus(c, id, next.status);
      if (next.status !== row.status) await addEvent(c, id, req.user.id, 'STATUS', { from: row.status, to: next.status });
      if (next.body) await addEvent(c, id, req.user.id, 'COMMENT', { body: next.body });
      await audit(c, req.user.id, `FEEDBACK_${b.action.toUpperCase()}`, 'feedback', id, { status: row.status }, { status: next.status });
    });
    res.json({ ok: true });
  }),
);

feedbackRouter.delete(
  '/:id',
  requirePermission('feedback.manage'),
  h(async (req, res) => {
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const r = await c.query('DELETE FROM feedback WHERE id = $1 RETURNING title', [id]);
      if (!r.rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy báo lỗi.');
      await audit(c, req.user.id, 'FEEDBACK_DELETE', 'feedback', id, r.rows[0], null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { feedbackRouter };
