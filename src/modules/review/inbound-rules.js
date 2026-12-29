// Thứ tự xử lý thư đến (mục 5), thuần logic.
const CODE_PATTERN = /REV-\d{4}-\d{4,}/i;
const AUTO_SENDER = /^(mailer-daemon|postmaster|no-?reply)@/i;
const AUTO_SUBJECT = /^\s*(automatic reply|auto[- ]?reply|out of office|trả lời tự động|undeliverable|delivery status notification)/i;
const IMAGE = /\.(png|jpe?g|gif|bmp|webp)$/i;

const codeInSubject = (subject) => CODE_PATTERN.exec(subject || '')?.[0].toUpperCase() || null;

const isAutomatic = ({ autoSubmitted, from, subject }, mailbox) => Boolean(autoSubmitted)
  || AUTO_SENDER.test(from) || AUTO_SUBJECT.test(subject || '')
  || Boolean(mailbox && from.toLowerCase() === mailbox.toLowerCase());

// Ảnh chữ ký, ảnh nhúng không tính là tệp hồ sơ.
const attachments = (files) => files.filter((f) => !IMAGE.test(f.name));

/*
 * f: duplicate, auto, authenticated, activeUser, thread ('NONE' | 'MATCHED' | 'UNKNOWN_CODE'),
 *    member, caseClosed, canSubmit, hasFiles, filesError
 */
function decideInbound(f) {
  if (f.duplicate) return 'DUPLICATE';
  if (f.auto) return 'IGNORED_AUTO';
  if (!f.authenticated || !f.activeUser) return 'QUARANTINED';
  if (f.thread === 'UNKNOWN_CODE') return 'TRIAGE';
  if (f.thread === 'NONE') {
    if (!f.hasFiles) return 'GUIDANCE';
    if (!f.canSubmit) return 'TRIAGE';
    return f.filesError ? 'REJECTED_FILE' : 'CREATED';
  }
  if (!f.member) return 'TRIAGE';
  if (f.caseClosed) return 'CLOSED_CASE';
  if (!f.hasFiles) return 'NOTE';
  return f.filesError ? 'REJECTED_FILE' : 'ATTACHED';
}

module.exports = { attachments, codeInSubject, decideInbound, isAutomatic };
