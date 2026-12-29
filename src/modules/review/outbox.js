// Gửi hàng đợi thư. Lỗi gửi không ảnh hưởng kết luận đã ghi, thử lại giãn dần.
const { tx } = require('../../shared/db');
const { audit } = require('../audit/index');
const { textToHtml } = require('./templates');

const MAX_ATTEMPTS = 10;
const BATCH = 50;

// Gửi một thư, giữ khóa dòng để không gửi trùng. Trả về false khi hết hàng đợi.
const sendOne = (mailer) => tx(async (c) => {
  const m = (await c.query(
    `SELECT id, to_email, subject, body, attempts, message_id, in_reply_to FROM review_mail_outbox
     WHERE status = 'QUEUED' AND next_attempt_at <= now() ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`,
  )).rows[0];
  if (!m) return false;
  try {
    await mailer.send({
      to: m.to_email, subject: m.subject, text: m.body, html: textToHtml(m.body), messageId: m.message_id,
      inReplyTo: m.in_reply_to, autoSubmitted: true,
    });
  } catch (e) {
    const attempts = m.attempts + 1;
    await c.query(
      `UPDATE review_mail_outbox SET attempts = $2, status = $3, error = $4, next_attempt_at = now() + make_interval(mins => $5)
       WHERE id = $1`,
      [m.id, attempts, attempts >= MAX_ATTEMPTS ? 'FAILED' : 'QUEUED', String(e.message).slice(0, 500), Math.min(2 ** attempts, 240)],
    );
    return true;
  }
  await c.query(
    `UPDATE review_mail_outbox SET status = 'SENT', attempts = attempts + 1, sent_at = now(), error = NULL WHERE id = $1`,
    [m.id],
  );
  await audit(c, null, 'REVIEW_MAIL_OUT', 'review_mail', m.id, null, { to: m.to_email });
  return true;
});

async function flushOutbox(mailer) {
  if (!mailer.canSend) return;
  for (let i = 0; i < BATCH; i += 1) if (!(await sendOne(mailer))) return;
}

module.exports = { flushOutbox };
