// Gửi hàng đợi thư. Lỗi gửi không ảnh hưởng kết luận đã ghi, thử lại giãn dần.
const { pool, tx } = require('../../shared/db');
const { audit } = require('../audit/index');
const { textToHtml } = require('./templates');

const MAX_ATTEMPTS = 10;
const BATCH = 50;
const MAX_FAILURES_IN_ROW = 3;

// Giữ chỗ một thư trong 10 phút rồi mới gửi, không giữ giao dịch khi chờ mạng.
const claim = () => tx(async (c) => {
  const m = (await c.query(
    `SELECT id, to_email, subject, body, attempts, message_id, in_reply_to FROM review_mail_outbox
     WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
  )).rows[0];
  if (m) await c.query(`UPDATE review_mail_outbox SET next_attempt_at = now() + interval '10 minutes' WHERE id = $1`, [m.id]);
  return m;
});

// Trả về null khi hết hàng đợi, ngược lại true nếu gửi được.
async function sendOne(mailer) {
  const m = await claim();
  if (!m) return null;
  try {
    await mailer.send({
      to: m.to_email, subject: m.subject, text: m.body, html: textToHtml(m.body), messageId: m.message_id,
      inReplyTo: m.in_reply_to, autoSubmitted: true,
    });
  } catch (e) {
    const attempts = m.attempts + 1;
    await pool.query(
      `UPDATE review_mail_outbox SET attempts = $2, status = $3, error = $4, next_attempt_at = now() + make_interval(mins => $5)
       WHERE id = $1`,
      [m.id, attempts, attempts >= MAX_ATTEMPTS ? 'FAILED' : 'QUEUED', String(e.message).slice(0, 500), Math.min(2 ** attempts, 240)],
    );
    return false;
  }
  await tx(async (c) => {
    await c.query(
      `UPDATE review_mail_outbox SET status = 'SENT', attempts = attempts + 1, sent_at = now(), error = NULL WHERE id = $1`,
      [m.id],
    );
    await audit(c, null, 'REVIEW_MAIL_OUT', 'review_mail', m.id, null, { to: m.to_email });
  });
  return true;
}

let flushing = false;

async function flushOutbox(mailer) {
  if (!mailer.canSend || flushing) return;
  flushing = true;
  try {
    let failures = 0;
    // Máy chủ thư đang lỗi thì dừng sớm, lượt sau thử tiếp.
    for (let i = 0; i < BATCH && failures < MAX_FAILURES_IN_ROW; i += 1) {
      const sent = await sendOne(mailer);
      if (sent === null) return;
      failures = sent ? 0 : failures + 1;
    }
  } finally {
    flushing = false;
  }
}

module.exports = { flushOutbox };
