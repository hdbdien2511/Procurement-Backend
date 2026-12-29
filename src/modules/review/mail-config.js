// Quy tắc cấu hình thư, thuần logic: kiểm tra dữ liệu, dùng lại mật khẩu, mã hóa, thông báo lỗi.
const { X509Certificate, createCipheriv, createDecipheriv, randomBytes, scryptSync } = require('crypto');

const MODES = ['off', 'mock', 'ews', 'imap_smtp'];
const PROTOCOLS = ['ews', 'imap_smtp'];
const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/;

// env: {mailMode, mailAddress}. Dùng khi chưa lưu cấu hình.
const defaults = (env = {}) => ({
  mode: env.mailMode === 'mock' ? 'mock' : 'off',
  mailAddress: env.mailAddress || '',
  username: '',
  domain: '',
  ews: { url: '', auth: 'ntlm' },
  imap: { host: '', port: 993, security: 'tls' },
  smtp: { host: '', port: 587, security: 'starttls' },
  caCert: '',
  pollSeconds: 60,
  maxMessageMb: 70,
});

// 'mock' đã lưu nhưng môi trường không còn cho phép thì coi như tắt.
const effectiveMode = (mode, mockAllowed) => (mode === 'mock' && !mockAllowed ? 'off' : mode);

class Invalid extends Error {
  constructor(message, code = 'VALIDATION') {
    super(message);
    this.code = code;
  }
}

function text(value, label, max = 200) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new Invalid(`${label} không hợp lệ.`);
  const out = value.trim();
  if (out.length > max || /[\u0000-\u001f\u007f]/.test(out)) throw new Invalid(`${label} không hợp lệ.`);
  return out;
}

function integer(value, label, min, max, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Invalid(`${label} phải từ ${min} đến ${max}.`);
  return n;
}

function choice(value, label, list, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (!list.includes(value)) throw new Invalid(`${label} không hợp lệ.`);
  return value;
}

function server(input, label, fallback) {
  const host = text(input?.host, `Máy chủ ${label}`, 253);
  if (host && !HOST.test(host)) throw new Invalid(`Máy chủ ${label}: chỉ nhập tên hoặc địa chỉ IP, không kèm giao thức, cổng.`);
  return {
    host,
    port: integer(input?.port, `Cổng ${label}`, 1, 65535, fallback.port),
    security: choice(input?.security, `Bảo mật ${label}`, ['tls', 'starttls'], fallback.security),
  };
}

function ewsUrl(value) {
  const raw = text(value, 'Địa chỉ EWS', 500);
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Invalid('Địa chỉ EWS không hợp lệ.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Invalid('Địa chỉ EWS phải dùng https và không chứa tài khoản.');
  }
  return raw;
}

function certificate(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 30000) throw new Invalid('Chứng chỉ CA không hợp lệ.');
  const pem = value.replace(/\r\n/g, '\n').trim();
  if (!pem) return '';
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g) || [];
  if (!blocks.length || blocks.join('').replace(/\s/g, '') !== pem.replace(/\s/g, '')) {
    throw new Invalid('Chứng chỉ CA phải ở dạng PEM và chỉ gồm chứng chỉ.');
  }
  try {
    blocks.forEach((b) => new X509Certificate(b));
  } catch {
    throw new Invalid('Không đọc được chứng chỉ CA.');
  }
  return blocks.join('\n');
}

// Trả về {value, password} hoặc {error: {code, message}}.
function parseSettings(body, { mockAllowed = false } = {}) {
  try {
    const b = body && typeof body === 'object' ? body : {};
    const base = defaults();
    const mode = choice(b.mode, 'Chế độ', MODES, null);
    if (!mode) throw new Invalid('Chưa chọn chế độ.');
    if (mode === 'mock' && !mockAllowed) throw new Invalid('Chế độ mô phỏng chỉ dùng được khi MAIL_MODE=mock.');
    const value = {
      mode,
      mailAddress: text(b.mailAddress, 'Địa chỉ hộp thư'),
      username: text(b.username, 'Tài khoản'),
      domain: text(b.domain, 'Miền', 100),
      ews: { url: ewsUrl(b.ews?.url), auth: choice(b.ews?.auth, 'Kiểu xác thực', ['ntlm', 'basic'], 'ntlm') },
      imap: server(b.imap, 'IMAP', base.imap),
      smtp: server(b.smtp, 'SMTP', base.smtp),
      caCert: certificate(b.caCert),
      pollSeconds: integer(b.pollSeconds, 'Chu kỳ nhận thư (giây)', 30, 3600, base.pollSeconds),
      maxMessageMb: integer(b.maxMessageMb, 'Dung lượng thư tối đa (MB)', 1, 100, base.maxMessageMb),
    };
    if (value.mailAddress && !EMAIL.test(value.mailAddress)) throw new Invalid('Địa chỉ hộp thư không hợp lệ.');
    if (PROTOCOLS.includes(mode)) {
      if (!value.mailAddress) throw new Invalid('Cần địa chỉ hộp thư.');
      if (!value.username) throw new Invalid('Cần tài khoản đăng nhập.');
      if (mode === 'ews' && !value.ews.url) throw new Invalid('Cần địa chỉ EWS.');
      if (mode === 'imap_smtp' && (!value.imap.host || !value.smtp.host)) throw new Invalid('Cần máy chủ IMAP và SMTP.');
    }
    const password = b.password === undefined || b.password === null ? '' : b.password;
    if (typeof password !== 'string' || password.length > 256) throw new Invalid('Mật khẩu không hợp lệ.');
    return { value, password };
  } catch (e) {
    if (!(e instanceof Invalid)) throw e;
    return { error: { code: e.code, message: e.message } };
  }
}

// Nơi mật khẩu được gửi tới. Đổi một trong các giá trị này thì không được dùng lại mật khẩu đã lưu.
const target = (s) => JSON.stringify([
  s.ews.url, s.imap.host.toLowerCase(), s.imap.port, s.imap.security,
  s.smtp.host.toLowerCase(), s.smtp.port, s.smtp.security, s.caCert, s.username, s.domain,
]);

/*
 * Chọn mật khẩu cho lần lưu hoặc thử kết nối.
 * Trả về {use: 'typed' | 'stored' | 'none'} hoặc {error}.
 */
function passwordChoice({ stored, hasStored, next, typed }) {
  if (typed) return { use: 'typed' };
  const again = (message) => ({ error: { code: 'PASSWORD_REQUIRED', message } });
  if (hasStored) {
    if (target(stored) !== target(next)) return again('Đã đổi máy chủ hoặc tài khoản, vui lòng nhập lại mật khẩu.');
    return { use: 'stored' };
  }
  return PROTOCOLS.includes(next.mode) ? again('Cần nhập mật khẩu.') : { use: 'none' };
}

const secretReady = (secret) => String(secret || '').length >= 32;
const keyOf = (secret) => {
  if (!secretReady(secret)) throw new Error('Chưa đặt MAIL_SECRET_KEY (từ 32 ký tự) trên máy chủ.');
  return scryptSync(secret, 'procurement-mail-settings', 32);
};

function encrypt(plain, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), data].map((x) => (Buffer.isBuffer(x) ? x.toString('base64') : x)).join(':');
}

function decrypt(stored, secret) {
  const key = keyOf(secret);
  try {
    const [version, iv, tag, data] = String(stored).split(':');
    if (version !== 'v1') throw new Error('version');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Không giải mã được mật khẩu đã lưu (MAIL_SECRET_KEY đã đổi?). Vui lòng nhập lại.');
  }
}

/*
 * Tên đăng nhập. Hộp thư dùng chung qua IMAP có dạng MIỀN\tài_khoản\bí_danh;
 * SMTP chỉ nhận MIỀN\tài_khoản.
 */
function loginNames(username, domain) {
  const full = domain && !username.includes('@') && !username.toLowerCase().startsWith(`${domain.toLowerCase()}\\`)
    ? `${domain}\\${username}` : username;
  const parts = full.split('\\');
  return { imap: full, smtp: parts.slice(0, 2).join('\\') };
}

// NTLM cần miền tách riêng.
function ntlmNames(username, domain) {
  const parts = username.split('\\');
  return parts.length > 1 ? { domain: parts[0], username: parts[1] } : { domain: domain || '', username };
}

// Đổi hộp thư hoặc máy chủ thì con trỏ cũ không còn giá trị.
const mailboxKey = (s) => JSON.stringify([
  s.mode, s.mailAddress.toLowerCase(), s.mode === 'ews' ? s.ews.url : `${s.imap.host.toLowerCase()}:${s.imap.port}`,
  s.username.toLowerCase(), s.domain.toLowerCase(),
]);

// Thông báo ngắn cho quản trị, không chứa mật khẩu.
function shortError(e, password) {
  const code = String(e?.code || '');
  let message = String(e?.message || 'Lỗi không xác định');
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(code) || /certificate|altname/i.test(message)) {
    return 'Chứng chỉ máy chủ không hợp lệ hoặc chưa được tin cậy (kiểm tra CA nội bộ và tên máy chủ).';
  }
  if (e?.authenticationFailed || code === 'EAUTH') {
    return 'Đăng nhập bị từ chối: sai tài khoản, mật khẩu, kiểu xác thực hoặc chưa được cấp quyền.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Không phân giải được tên máy chủ.';
  if (code === 'ECONNREFUSED') return 'Máy chủ từ chối kết nối (sai cổng hoặc dịch vụ chưa bật).';
  if (/TIMEOUT|ETIMEDOUT/i.test(code) || /timed? ?out/i.test(message)) return 'Hết thời gian chờ máy chủ thư.';
  if (password) message = message.split(password).join('***').split(Buffer.from(password).toString('base64')).join('***');
  return message.replace(/[\u0000-\u001f]+/g, ' ').slice(0, 200);
}

module.exports = {
  EMAIL, MODES, PROTOCOLS, decrypt, defaults, effectiveMode, encrypt, loginNames, mailboxKey, ntlmNames, parseSettings,
  passwordChoice, secretReady, shortError,
};
