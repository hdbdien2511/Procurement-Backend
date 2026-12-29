// Đọc, ghi bảng review_mail_settings.
const { config } = require('../../shared/config');
const { pool, tx } = require('../../shared/db');
const { HttpError } = require('../../shared/http');
const { audit } = require('../audit/index');
const rules = require('./mail-config');

const mockAllowed = () => config.mailMode === 'mock';

const fromRow = (r) => ({
  mode: rules.effectiveMode(r.mode, mockAllowed()),
  mailAddress: r.mail_address,
  username: r.username,
  domain: r.domain,
  ews: { url: r.ews_url, auth: r.ews_auth },
  imap: { host: r.imap_host, port: r.imap_port, security: r.imap_security },
  smtp: { host: r.smtp_host, port: r.smtp_port, security: r.smtp_security },
  caCert: r.ca_cert,
  pollSeconds: r.poll_seconds,
  maxMessageMb: r.max_message_mb,
});

const row = async (c, lock = '') => (await c.query(`SELECT * FROM review_mail_settings WHERE id = 1 ${lock}`)).rows[0];
const settingsOf = (r) => (r ? fromRow(r) : rules.defaults(config));

// Cấu hình đang hiệu lực, không kèm mật khẩu.
const load = async (c = pool) => settingsOf(await row(c));

// Cấu hình đã lưu kèm mật khẩu rõ để kết nối, con trỏ nhận thư.
async function loadForUse() {
  const r = await row(pool);
  const settings = settingsOf(r);
  if (rules.PROTOCOLS.includes(settings.mode) && r?.password_enc) {
    settings.password = rules.decrypt(r.password_enc, config.mailSecretKey);
  }
  return { settings, cursor: r?.cursor || null };
}

const fail = ({ code, message }) => new HttpError(400, code, message);

function parse(body) {
  const out = rules.parseSettings(body, { mockAllowed: mockAllowed() });
  if (out.error) throw fail(out.error);
  return out;
}

function passwordFor(r, next, typed) {
  const choice = rules.passwordChoice({ stored: settingsOf(r), hasStored: Boolean(r?.password_enc), next, typed });
  if (choice.error) throw fail(choice.error);
  return choice.use;
}

// Giá trị chưa lưu trên biểu mẫu, dùng để thử kết nối.
async function formSettings(body) {
  const { value, password } = parse(body);
  const r = await row(pool);
  const use = passwordFor(r, value, password);
  if (!rules.PROTOCOLS.includes(value.mode)) return value;
  try {
    return { ...value, password: use === 'typed' ? password : rules.decrypt(r.password_enc, config.mailSecretKey) };
  } catch (e) {
    throw fail({ code: 'PASSWORD_REQUIRED', message: e.message });
  }
}

const audited = ({ caCert, ...s }, hasPassword) => ({ ...s, hasCaCert: Boolean(caCert), hasPassword });

async function save(userId, body) {
  const { value: v, password } = parse(body);
  if (password && !rules.secretReady(config.mailSecretKey)) {
    throw fail({ code: 'SECRET_KEY_MISSING', message: 'Chưa đặt MAIL_SECRET_KEY (từ 32 ký tự) trên máy chủ nên không lưu được mật khẩu.' });
  }
  await tx(async (c) => {
    await c.query('INSERT INTO review_mail_settings (id, mode, mail_address) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING',
      [rules.defaults(config).mode, rules.defaults(config).mailAddress]);
    const before = await row(c, 'FOR UPDATE');
    const use = passwordFor(before, v, password);
    let passwordEnc = before.password_enc;
    if (use === 'typed') passwordEnc = rules.encrypt(password, config.mailSecretKey);
    await c.query(
      `UPDATE review_mail_settings SET mode = $1, mail_address = $2, username = $3, domain = $4, password_enc = $5,
         ews_url = $6, ews_auth = $7, imap_host = $8, imap_port = $9, imap_security = $10, smtp_host = $11, smtp_port = $12,
         smtp_security = $13, ca_cert = $14, poll_seconds = $15, max_message_mb = $16, last_error = NULL, last_poll_ok = NULL,
         updated_by = $17, updated_at = now()
       WHERE id = 1`,
      [v.mode, v.mailAddress, v.username, v.domain, passwordEnc, v.ews.url, v.ews.auth, v.imap.host, v.imap.port,
        v.imap.security, v.smtp.host, v.smtp.port, v.smtp.security, v.caCert, v.pollSeconds, v.maxMessageMb, userId],
    );
    await audit(c, userId, 'REVIEW_MAIL_SETTINGS', 'review_mail_settings', 1,
      audited(fromRow(before), Boolean(before.password_enc)),
      { ...audited(v, Boolean(passwordEnc)), passwordChanged: use === 'typed', caCertChanged: before.ca_cert !== v.caCert });
  });
}

// Dữ liệu cho trang quản trị: không có mật khẩu, nội dung thư hay hồ sơ.
async function view() {
  const r = await row(pool);
  const counts = (await pool.query(
    `SELECT count(*) FILTER (WHERE status = 'QUEUED')::int AS queued, count(*) FILTER (WHERE status = 'FAILED')::int AS failed,
            max(sent_at) AS "lastSentAt" FROM review_mail_outbox`,
  )).rows[0];
  const by = r?.updated_by
    ? (await pool.query('SELECT full_name FROM public_users WHERE id = $1', [r.updated_by])).rows[0] : null;
  return {
    ...settingsOf(r),
    hasPassword: Boolean(r?.password_enc),
    mockAllowed: mockAllowed(),
    secretKeyReady: rules.secretReady(config.mailSecretKey),
    status: {
      lastPollAt: r?.last_poll_at || null,
      lastPollOk: r?.last_poll_ok ?? null,
      lastError: r?.last_error || null,
      lastReceived: r?.last_received || 0,
      lastSentAt: counts.lastSentAt,
      queued: counts.queued,
      failed: counts.failed,
    },
    updatedAt: r?.updated_at || null,
    updatedByName: by?.full_name || null,
  };
}

const saveCursor = (cursor) => pool.query('UPDATE review_mail_settings SET cursor = $1::jsonb WHERE id = 1', [JSON.stringify(cursor)]);

const saveStatus = (ok, error, received) => pool.query(
  'UPDATE review_mail_settings SET last_poll_at = now(), last_poll_ok = $1, last_error = $2, last_received = $3 WHERE id = 1',
  [ok, error, received],
);

module.exports = { formSettings, load, loadForUse, save, saveCursor, saveStatus, view };
