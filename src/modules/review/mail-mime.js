// Ánh xạ thư đã phân tích (mailparser) sang dữ liệu xử lý, và dựng thư đi. Thuần logic.

// Mọi giá trị của một header, chỉ ở phần đầu thư ngoài cùng.
const headerValues = (parsed, key) => (parsed.headerLines || [])
  .filter((h) => h.key === key)
  .map((h) => h.line.slice(h.line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim());

const clean = (value, max) => String(value || '').replace(/\u0000/g, '').slice(0, max);

function factsFromParsed(parsed, fallbackId) {
  const from = parsed.from?.value || [];
  const oneFrom = from.length === 1 && headerValues(parsed, 'from').length <= 1;
  const authAs = headerValues(parsed, 'x-ms-exchange-organization-authas');
  const auto = headerValues(parsed, 'auto-submitted').some((v) => !/^no\b/i.test(v))
    || headerValues(parsed, 'precedence').some((v) => /^(bulk|junk|list|auto[_-]reply)\b/i.test(v))
    // Thư báo không gửi được, báo đã đọc.
    || headerValues(parsed, 'content-type').some((v) => /^multipart\/report\b/i.test(v));
  const references = [].concat(parsed.references || []).flatMap((r) => String(r).split(/\s+/)).filter(Boolean);
  return {
    from: oneFrom ? clean(from[0].address, 320) : '',
    subject: clean(parsed.subject, 1000),
    body: clean(parsed.text, 20000),
    messageId: clean(parsed.messageId, 500) || fallbackId,
    inReplyTo: clean(parsed.inReplyTo, 500) || null,
    references: references.slice(-50),
    autoSubmitted: auto,
    // Exchange tự gắn header này; có nhiều hơn một thì không tin.
    authenticated: oneFrom && authAs.length === 1 && authAs[0] === 'Internal',
    files: (parsed.attachments || [])
      .filter((a) => a.filename && !/pkcs7/i.test(a.contentType || ''))
      .map((a) => ({ name: a.filename, data: a.content })),
  };
}

// Cấu hình thư đi cho nodemailer (dùng cho cả SMTP và MIME gửi qua EWS).
function messageOptions({ mailAddress }, { to, subject, text, html, messageId, inReplyTo, autoSubmitted, attachments }) {
  const out = {
    from: mailAddress, replyTo: mailAddress, to, subject, text, html, messageId,
    disableFileAccess: true, disableUrlAccess: true,
  };
  if (attachments) out.attachments = attachments;
  if (inReplyTo) Object.assign(out, { inReplyTo, references: inReplyTo });
  if (autoSubmitted) out.headers = { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All' };
  return out;
}

module.exports = { factsFromParsed, messageOptions };
