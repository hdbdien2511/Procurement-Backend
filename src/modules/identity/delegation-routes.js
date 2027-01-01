// Ủy quyền phê duyệt có thời hạn. Người giữ vai trò duyệt tự ủy quyền; ADMIN xem và thu hồi.
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, can, requirePermission } = require('./middleware');
const { APPROVE_TYPES, isSystemRole } = require('./permissions');
const { pool, tx } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');
const { isIsoDate } = require('../../shared/dates');

const delegationsRouter = Router();
delegationsRouter.use(authenticate);

// z.coerce.date() tự cuộn 2027-02-30 sang tháng 3, nên kiểm phần ngày trước khi đổi.
const dateTime = z.string()
  .refine((v) => isIsoDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)), 'Ngày giờ không hợp lệ.')
  .transform((v) => new Date(v));

const APPROVE = [...APPROVE_TYPES, 'review_case'].map((t) => `${t}.approve`);

// Chỉ ủy quyền vai trò của chính mình, không ủy quyền lại vai trò được ủy quyền.
const ownApproveRoles = (user) => user.roles.filter((r) => (user.rolePerms[r] || []).some((p) => APPROVE.includes(p)));

const SELECT = `SELECT d.id, d.from_user AS "fromUserId", f.full_name AS "fromName", d.to_user AS "toUserId", t.full_name AS "toName",
    d.role_code AS "roleCode", r.name AS "roleName", d.starts_at AS "startsAt", d.ends_at AS "endsAt", d.reason,
    d.revoked_at AS "revokedAt"
  FROM delegations d JOIN users f ON f.id = d.from_user JOIN users t ON t.id = d.to_user JOIN roles r ON r.code = d.role_code`;

delegationsRouter.get(
  '/',
  requirePermission(...APPROVE, 'delegation.revoke'),
  h(async (req, res) => {
    const user = req.user;
    const all = can(user, 'delegation.revoke');
    const items = await pool.query(
      `${SELECT} ${all ? '' : 'WHERE d.from_user = $1 OR d.to_user = $1'} ORDER BY d.id DESC LIMIT 500`,
      all ? [] : [user.id],
    );
    const own = ownApproveRoles(user);
    let roles = [];
    let users = [];
    if (own.length) {
      roles = (await pool.query('SELECT code, name FROM roles WHERE code = ANY($1) ORDER BY code', [own])).rows;
      users = (await pool.query(
        `SELECT u.id, u.full_name AS "fullName" FROM users u
         WHERE u.active AND u.id <> $1
           AND NOT EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.code = ur.role_code WHERE ur.user_id = u.id AND r.is_system)
         ORDER BY u.full_name`,
        [user.id],
      )).rows;
    }
    res.json({ items: items.rows, roles, users });
  }),
);

delegationsRouter.post(
  '/',
  requirePermission(...APPROVE),
  h(async (req, res) => {
    const user = req.user;
    const b = z
      .object({
        toUserId: z.number().int(),
        roleCode: z.string(),
        startsAt: dateTime,
        endsAt: dateTime,
        reason: z.string().trim().max(500).nullish(),
      })
      .parse(req.body);
    if (!ownApproveRoles(user).includes(b.roleCode)) {
      throw new HttpError(403, 'NOT_OWN_ROLE', 'Chỉ ủy quyền được vai trò duyệt của chính bạn.');
    }
    if (b.toUserId === user.id) throw new HttpError(400, 'SELF_DELEGATION', 'Không ủy quyền cho chính mình.');
    if (b.endsAt <= b.startsAt || b.endsAt <= new Date()) {
      throw new HttpError(400, 'BAD_PERIOD', 'Thời điểm kết thúc phải sau thời điểm bắt đầu và sau hiện tại.');
    }
    const id = await tx(async (c) => {
      const t = await c.query(
        `SELECT u.active, COALESCE((SELECT array_agg(role_code) FROM user_roles WHERE user_id = u.id), '{}') AS roles
         FROM users u WHERE u.id = $1`,
        [b.toUserId],
      );
      if (!t.rows[0] || !t.rows[0].active) throw new HttpError(400, 'BAD_USER', 'Người nhận không tồn tại hoặc đã khóa.');
      if (t.rows[0].roles.some(isSystemRole)) {
        throw new HttpError(403, 'SYSTEM_ACCOUNT', 'Tài khoản quản trị không nhận ủy quyền phê duyệt.');
      }
      const r = await c.query(
        'INSERT INTO delegations (from_user, to_user, role_code, starts_at, ends_at, reason) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [user.id, b.toUserId, b.roleCode, b.startsAt, b.endsAt, b.reason || null],
      );
      await audit(c, user.id, 'DELEGATION_CREATE', 'delegation', r.rows[0].id, null, b);
      return r.rows[0].id;
    });
    res.status(201).json({ id });
  }),
);

delegationsRouter.delete(
  '/:id',
  requirePermission(...APPROVE, 'delegation.revoke'),
  h(async (req, res) => {
    const user = req.user;
    const id = z.coerce.number().int().parse(req.params.id);
    await tx(async (c) => {
      const d = (await c.query('SELECT from_user, revoked_at FROM delegations WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!d || (d.from_user !== user.id && !can(user, 'delegation.revoke'))) {
        throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy ủy quyền.');
      }
      if (d.revoked_at) throw new HttpError(409, 'BAD_STATE', 'Ủy quyền đã được thu hồi.');
      await c.query('UPDATE delegations SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [id, user.id]);
      await audit(c, user.id, 'DELEGATION_REVOKE', 'delegation', id, null, null);
    });
    res.json({ ok: true });
  }),
);

module.exports = { delegationsRouter };
