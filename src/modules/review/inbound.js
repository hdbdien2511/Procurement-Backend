// Xử lý một thư đến. Dùng chung cho /mail/simulate và bộ đọc hộp thư (EWS, IMAP).
const { randomUUID } = require('crypto');
const { tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { findUserByEmail, userAccess } = require('../identity/index');
const cases = require('./cases');
const { cleanName } = require('./file-policy');
const { attachments, codeInSubject, decideInbound, isAutomatic } = require('./inbound-rules');
const { load } = require('./mail-store');
const notify = require('./notify');
const repo = require('./repo');
const { OPEN_STATUSES, SUBMIT } = require('./rules');
const uploads = require('./uploads');

const NOTES = {
  IGNORED_AUTO: 'Thư tự động, không trả lời.',
  QUARANTINED: 'Cách ly: thư chưa xác thực hoặc người gửi không phải người dùng nội bộ đang hoạt động.',
  TRIAGE: 'Chờ phân loại: mã hồ sơ không khớp, người gửi không thuộc hồ sơ hoặc không có quyền gửi.',
  GUIDANCE: 'Thư không có tệp, đã gửi hướng dẫn.',
  CLOSED_CASE: 'Hồ sơ đã kết thúc.',
};

// Nối chuỗi: In-Reply-To / References đã lưu trước, sau đó mới đến mã trên tiêu đề.
async function findThread(c, mail) {
  const ids = [mail.inReplyTo, ...(mail.references || [])].filter(Boolean);
  if (ids.length) {
    const r = await c.query(
      `SELECT case_id FROM review_mail_outbox WHERE message_id = ANY($1) AND case_id IS NOT NULL
       UNION ALL SELECT case_id FROM review_mail_inbound WHERE message_id = ANY($1) AND case_id IS NOT NULL LIMIT 1`,
      [ids],
    );
    if (r.rows[0]) return { thread: 'MATCHED', caseId: r.rows[0].case_id };
  }
  const code = codeInSubject(mail.subject);
  if (!code) return { thread: 'NONE', caseId: null };
  const found = (await c.query('SELECT id FROM review_cases WHERE code = $1', [code])).rows[0];
  return found ? { thread: 'MATCHED', caseId: found.id } : { thread: 'UNKNOWN_CODE', caseId: null };
}

const titleFrom = (subject) => {
  const t = String(subject || '').replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, '').trim().slice(0, 250);
  return t.length >= 5 ? t : `Hồ sơ qua email ${t}`.trim();
};

async function handle(c, mail) {
  const messageId = mail.messageId || `<in-${randomUUID()}@procurement.local>`;
  const inserted = await c.query(
    `INSERT INTO review_mail_inbound (message_id, from_email, subject, outcome) VALUES ($1,$2,$3,'PROCESSING')
     ON CONFLICT (message_id) DO NOTHING RETURNING id`,
    [messageId, mail.from, mail.subject],
  );
  if (!inserted.rowCount) {
    const note = `Trùng Message-ID ${messageId}.`;
    await c.query(
      `INSERT INTO review_mail_inbound (message_id, from_email, subject, outcome, note) VALUES (NULL,$1,$2,'DUPLICATE',$3)`,
      [mail.from, mail.subject, note],
    );
    return { outcome: 'DUPLICATE', caseId: null, note };
  }

  const files = attachments(mail.files || []).map((f) => ({ name: cleanName(f.name), data: f.data }));
  const sender = await findUserByEmail(c, mail.from);
  const user = sender ? await userAccess(c, sender.id) : null;
  const { thread, caseId: matched } = await findThread(c, mail);
  let kase = matched ? await repo.lockCase(c, matched) : null;
  const parts = kase ? await repo.partsOf(c, [kase.id]) : [];
  const isRequester = Boolean(kase && user && kase.requesterId === user.id);
  const facts = {
    auto: isAutomatic(mail, (await load(c)).mailAddress),
    authenticated: mail.authenticated === true,
    activeUser: Boolean(user?.active),
    thread,
    member: Boolean(kase && user && (isRequester || parts.some((p) => p.assigneeId === user.id)
      || user.permissions.includes('review.coordinate'))),
    caseClosed: Boolean(kase && !OPEN_STATUSES.includes(kase.status)),
    canSubmit: Boolean(user && SUBMIT.some((p) => user.permissions.includes(p))),
    hasFiles: files.length > 0,
  };
  let outcome = decideInbound(facts);
  let prepared = [];
  let note = NOTES[outcome] || null;
  // Chỉ kiểm tra, quét tệp khi người gửi đã qua các bước trên.
  if (outcome === 'CREATED' || outcome === 'ATTACHED') {
    try {
      prepared = await uploads.inspect(files);
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      // Máy quét hỏng không phải lỗi của thư: giữ lại, lượt sau xử lý tiếp.
      if (e.code === 'SCAN_ERROR') throw Object.assign(e, { network: true });
      outcome = decideInbound({ ...facts, filesError: e.code });
      note = e.message;
    }
  }

  const body = String(mail.body || '').trim().slice(0, 10000);
  const text = body || '(thư không có nội dung)';
  const reply = (subject, content) => notify.enqueue(c, { to: sender, subject, body: content, kase, auto: true, inReplyTo: messageId });
  const record = (visibility) => repo.addMessage(c, kase.id, {
    channel: 'EMAIL', authorId: user.id, body: text, visibility, messageId, inReplyTo: mail.inReplyTo || null,
  });
  if (outcome === 'CREATED') {
    kase = await cases.createCase(c, user, { docType: mail.docType, title: titleFrom(mail.subject) }, prepared, 'EMAIL');
    if (body) await record('SHARED');
    note = `Tạo hồ sơ ${kase.code}.`;
  } else if (outcome === 'ATTACHED' && isRequester) {
    const round = await cases.addVersion(c, user, kase.id, prepared, body, 'EMAIL');
    note = `Bản mới, vòng ${round}.`;
  } else if (outcome === 'ATTACHED') {
    await uploads.saveReviewerFiles(c, kase, prepared, { basedOnRound: kase.round, uploadedBy: user.id, channel: 'EMAIL' });
    if (body) await record('INTERNAL');
    await reply('Đã lưu bản góp ý', `Bản góp ý được lưu nội bộ vào ${kase.code}. Thư không đổi trạng thái; vui lòng kết luận trên cổng.`);
    note = 'Lưu bản góp ý nội bộ.';
  } else if (outcome === 'NOTE') {
    await record(isRequester ? 'SHARED' : 'INTERNAL');
    if (!isRequester) await reply('Nhắc kết luận', `Trao đổi đã lưu vào ${kase.code}. Kết luận chỉ ghi nhận trên cổng.`);
    note = 'Ghi vào dòng thời gian.';
  } else if (outcome === 'GUIDANCE') {
    await reply('Hướng dẫn gửi hồ sơ',
      'Để tạo hồ sơ rà soát, vui lòng đính kèm tệp .docx, .xlsx, .pdf hoặc .msg (không gửi liên kết SharePoint/OneDrive).');
  } else if (outcome === 'CLOSED_CASE') {
    await record('INTERNAL');
    await reply('Hồ sơ đã đóng', `Hồ sơ ${kase.code} đã kết thúc. Vui lòng tạo hồ sơ mới và ghi rõ mã ${kase.code} trong nội dung.`);
  } else if (outcome === 'REJECTED_FILE') {
    await reply('Không nhận được tệp', `${note}\nVui lòng gửi lại tệp hợp lệ hoặc nộp trên cổng.`);
  }

  // Thư cách ly và thư chờ phân loại không gắn vào hồ sơ.
  const caseId = ['QUARANTINED', 'TRIAGE', 'IGNORED_AUTO'].includes(outcome) ? null : kase?.id ?? null;
  await c.query('UPDATE review_mail_inbound SET outcome = $2, note = $3, case_id = $4 WHERE id = $1', [
    inserted.rows[0].id, outcome, note, caseId,
  ]);
  await repo.log(c, user?.id ?? null, 'MAIL_IN', caseId, { outcome, from: mail.from });
  return { outcome, caseId, note };
}

const processInbound = (mail) => tx((c) => handle(c, mail));

// Thư bị bỏ qua (quá lớn, lỗi nhiều lần) chỉ ghi nhật ký thư đến.
const logSkipped = (mail, note) => tx(async (c) => {
  await c.query(
    `INSERT INTO review_mail_inbound (message_id, from_email, subject, outcome, note) VALUES (NULL,$1,$2,'SKIPPED',$3)`,
    [mail.from || '', mail.subject || '', note],
  );
  await repo.log(c, null, 'MAIL_IN', null, { outcome: 'SKIPPED', from: mail.from || '' });
});

module.exports = { logSkipped, processInbound };
