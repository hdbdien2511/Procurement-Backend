// Mọi thư đi đều qua hàng đợi review_mail_outbox.
const { randomUUID } = require('crypto');
const { config } = require('../../shared/config');
const { userProfile, usersWithPermission } = require('../identity/index');
const { load } = require('./mail-store');
const { PART_LABELS, eligible } = require('./rules');
const { mailSubject } = require('./templates');

// Số thư tự động (trả lời thư đến) tối đa tới một người trong một giờ, chống vòng lặp.
const AUTO_LIMIT_PER_HOUR = 10;

async function enqueue(c, { to, subject, body, kase = null, auto = false, inReplyTo = null }) {
  // Thông báo trong app không phụ thuộc cấu hình thư.
  if (to?.id) {
    await c.query('INSERT INTO review_notifications (user_id, case_id, title, body) VALUES ($1,$2,$3,$4)', [to.id, kase?.id ?? null, subject, body]);
  }
  if (!to?.email) return;
  // Đang tắt thư: ghi vết nhưng không xếp hàng, tránh gửi dồn thư cũ khi bật thư.
  let status = (await load(c)).mode === 'off' ? 'SUPPRESSED' : 'QUEUED';
  if (auto && status === 'QUEUED') {
    const r = await c.query(
      `SELECT count(*)::int AS n FROM review_mail_outbox
       WHERE lower(to_email) = lower($1) AND auto AND status <> 'SUPPRESSED' AND created_at > now() - interval '1 hour'`,
      [to.email],
    );
    if (r.rows[0].n >= AUTO_LIMIT_PER_HOUR) status = 'SUPPRESSED';
  }
  const link = config.reviewAppUrl ? `\n\nĐăng nhập cổng để xem: ${config.reviewAppUrl}` : '\n\nĐăng nhập cổng eProcurement để xem.';
  await c.query(
    `INSERT INTO review_mail_outbox (case_id, to_user, to_email, subject, body, auto, status, message_id, in_reply_to)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [kase?.id ?? null, to.id ?? null, to.email, mailSubject(subject, kase?.code), body + link, auto, status,
      `<rev-${randomUUID()}@procurement.local>`, inReplyTo],
  );
}

// Thông báo trong app cho module khác; link là đường dẫn mở trong app.
async function notifyInApp(c, userId, { title, body, link = null }) {
  await c.query('INSERT INTO review_notifications (user_id, title, body, link) VALUES ($1,$2,$3,$4)', [userId, title, body, link]);
}

async function toRequester(c, kase, subject, body, extra = {}) {
  await enqueue(c, { to: await userProfile(c, kase.requesterId), subject, body, kase, ...extra });
}

async function coordinators(c, kase) {
  return (await usersWithPermission(c, 'review.coordinate')).filter((u) => u.id !== kase.requesterId);
}

// Người rà soát đủ điều kiện cho một loại phiếu, không gồm người đề xuất.
async function eligibleUsers(c, kase, part, role = null) {
  const users = await usersWithPermission(c, part === 'LEGAL' ? 'review.legal' : 'review.finance');
  return users.filter((u) => u.id !== kase.requesterId
    && eligible({ roles: u.roles, permissions: ['review.legal', 'review.finance'] }, part, kase.docType, role));
}

// Người phụ trách; phiếu chưa phân công thì cả nhóm.
async function toReviewers(c, kase, parts, subject, body) {
  const seen = new Set();
  for (const p of parts) {
    const list = p.assigneeId ? [await userProfile(c, p.assigneeId)] : await eligibleUsers(c, kase, p.part, p.roleCode);
    for (const u of list) {
      if (!u || seen.has(u.id)) continue;
      seen.add(u.id);
      await enqueue(c, { to: u, subject, body: `${body}\nPhiếu: ${PART_LABELS[p.part]}. Hồ sơ: ${kase.title}`, kase });
    }
  }
}

module.exports = { coordinators, eligibleUsers, enqueue, notifyInApp, toRequester, toReviewers };
