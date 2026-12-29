// Exchange qua IMAP (nhận) và SMTP (gửi). Thư viện được nạp khi dùng.
const tls = require('tls');
const { loginNames } = require('./mail-config');

const BATCH = 50;
const CONNECT_MS = 20000;
const IDLE_MS = 60000;

// Luôn kiểm tra chứng chỉ; CA nội bộ được thêm vào danh sách gốc.
const tlsOptions = (caCert) => ({
  rejectUnauthorized: true,
  minVersion: 'TLSv1.2',
  ...(caCert ? { ca: [...tls.rootCertificates, caCert] } : {}),
});

function smtp(settings) {
  const nodemailer = require('nodemailer');
  const { host, port, security } = settings.smtp;
  return nodemailer.createTransport({
    host,
    port,
    secure: security === 'tls',
    requireTLS: security === 'starttls',
    auth: { user: loginNames(settings.username, settings.domain).smtp, pass: settings.password },
    tls: tlsOptions(settings.caCert),
    connectionTimeout: CONNECT_MS,
    greetingTimeout: CONNECT_MS,
    socketTimeout: IDLE_MS,
  });
}

// Mở INBOX chỉ đọc: không đánh dấu đã đọc, không xóa.
async function open(settings) {
  const { ImapFlow } = require('imapflow');
  const { host, port, security } = settings.imap;
  const client = new ImapFlow({
    host,
    port,
    secure: security === 'tls',
    ...(security === 'starttls' ? { doSTARTTLS: true } : {}),
    auth: { user: loginNames(settings.username, settings.domain).imap, pass: settings.password },
    tls: tlsOptions(settings.caCert),
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_MS,
    greetingTimeout: CONNECT_MS,
    socketTimeout: IDLE_MS,
  });
  // Không có listener thì lỗi socket làm dừng cả tiến trình.
  client.on('error', () => {});
  try {
    await client.connect();
    await client.mailboxOpen('INBOX', { readOnly: true });
  } catch (e) {
    client.close();
    throw e;
  }

  const guard = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (!client.usable) e.network = true;
      throw e;
    }
  };
  const baseline = async () => ({
    uidValidity: String(client.mailbox.uidValidity),
    lastUid: Number(client.mailbox.uidNext) - 1,
  });
  return {
    baseline,
    list: (state) => guard(async () => {
      if (state.uidValidity !== String(client.mailbox.uidValidity)) return { state: await baseline(), items: [], more: false };
      const found = await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true });
      if (!found) throw Object.assign(new Error('Máy chủ IMAP không trả danh sách thư.'), { network: true });
      // "n:*" luôn trả về thư cuối, kể cả khi đã đọc.
      const uids = found.filter((u) => u > state.lastUid).sort((a, b) => a - b);
      if (!uids.length) return { state, items: [], more: false };
      const take = uids.slice(0, BATCH);
      const rows = await client.fetchAll(take.join(','), { uid: true, size: true, envelope: true }, { uid: true });
      const items = rows.sort((a, b) => a.uid - b.uid).map((m) => ({
        id: m.uid,
        size: m.size || 0,
        from: String(m.envelope?.from?.[0]?.address || '').replace(/\u0000/g, '').slice(0, 320),
        subject: String(m.envelope?.subject || '').replace(/\u0000/g, '').slice(0, 200),
      }));
      return { state: { ...state, lastUid: take[take.length - 1] }, items, more: uids.length > take.length };
    }),
    fetch: (item) => guard(async () => {
      const m = await client.fetchOne(String(item.id), { source: true }, { uid: true });
      return m?.source || null;
    }),
    close: () => client.logout().catch(() => client.close()),
  };
}

function createImapSmtp(settings) {
  return {
    open: () => open(settings),
    async send(options) {
      const transport = smtp(settings);
      try {
        await transport.sendMail(options);
      } finally {
        transport.close();
      }
    },
    checks: [
      ['Kết nối, đăng nhập IMAP và mở Hộp thư đến', async () => { await (await open(settings)).close(); }],
      ['Kết nối và đăng nhập SMTP', async () => {
        const transport = smtp(settings);
        try {
          await transport.verify();
        } finally {
          transport.close();
        }
      }],
    ],
  };
}

module.exports = { createImapSmtp, tlsOptions };
