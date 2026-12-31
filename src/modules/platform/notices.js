// Hàng đợi thư thông báo. Ghi cùng giao dịch nghiệp vụ, gửi sau: gửi lỗi không chặn nghiệp vụ.
const { pool, tx } = require('../../shared/db');

const MAX_ATTEMPTS = 10;
const BATCH = 50;
const MAX_FAILURES_IN_ROW = 3;

// attachment: {name, data: Buffer}, tùy chọn.
async function queueNotice(c, { toUser = null, toEmail, subject, body, dedupeKey = null, attachment = null }) {
  await c.query(
    `INSERT INTO notice_mails (to_user, to_email, subject, body, dedupe_key, attachment_name, attachment)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (dedupe_key) DO NOTHING`,
    [toUser, toEmail, String(subject).replace(/[\r\n]+/g, ' ').trim(), body, dedupeKey, attachment?.name || null, attachment?.data || null],
  );
}

// Giữ chỗ 10 phút rồi mới gửi, không giữ giao dịch khi chờ mạng.
const claim = () => tx(async (c) => {
  const m = (await c.query(
    `SELECT id, to_email, subject, body, attempts, attachment_name, attachment FROM notice_mails
     WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
  )).rows[0];
  if (m) await c.query(`UPDATE notice_mails SET next_attempt_at = now() + interval '10 minutes' WHERE id = $1`, [m.id]);
  return m;
});

let flushing = false;

// mailer: {canSend, send}. Người gọi cung cấp, để module nền tảng không phụ thuộc module nghiệp vụ.
async function flushNotices(mailer) {
  if (!mailer.canSend || flushing) return;
  flushing = true;
  try {
    // Thư để quá 7 ngày (kết nối tắt lâu) không còn giá trị.
    await pool.query(`UPDATE notice_mails SET status = 'FAILED', error = 'Quá hạn gửi' WHERE status = 'QUEUED' AND created_at < now() - interval '7 days'`);
    let failures = 0;
    for (let i = 0; i < BATCH && failures < MAX_FAILURES_IN_ROW; i += 1) {
      const m = await claim();
      if (!m) return;
      try {
        await mailer.send({ to: m.to_email, subject: m.subject, text: m.body, messageId: `<notice-${m.id}@procurement.local>`, autoSubmitted: true,
          ...(m.attachment ? { attachments: [{ filename: m.attachment_name, content: m.attachment }] } : {}) });
        await pool.query(`UPDATE notice_mails SET status = 'SENT', attempts = attempts + 1, sent_at = now(), error = NULL WHERE id = $1`, [m.id]);
        failures = 0;
      } catch (e) {
        const attempts = m.attempts + 1;
        await pool.query(
          `UPDATE notice_mails SET attempts = $2, status = $3, error = $4, next_attempt_at = now() + make_interval(mins => $5) WHERE id = $1`,
          [m.id, attempts, attempts >= MAX_ATTEMPTS ? 'FAILED' : 'QUEUED', String(e.message).slice(0, 500), Math.min(2 ** attempts, 240)],
        );
        failures += 1;
      }
    }
  } finally {
    flushing = false;
  }
}

module.exports = { flushNotices, queueNotice };
