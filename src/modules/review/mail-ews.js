// Exchange 2016 qua EWS: SOAP trên https, xác thực Basic hoặc NTLM.
// TLS do https của Node đảm nhiệm; httpntlm chỉ dùng để tạo thông điệp NTLM.
const https = require('https');
const tls = require('tls');
const { ntlmNames } = require('./mail-config');
const { tlsOptions } = require('./mail-imap-smtp');
const soap = require('./mail-soap');

const IDLE_MS = 60000;
const TOTAL_MS = 300000;
const SMALL_RESPONSE = 5 * 1024 * 1024;
const BATCH = 50;
// Lỗi của máy chủ, không phải của riêng một thư: thử lại lượt sau.
const TRANSIENT = /ServerBusy|Transient|StoreUnavailable|ConnectionFailed|Timeout|InternalServerError|AccessDenied|NonExistentMailbox|FolderNotFound/;

const network = (message, extra = {}) => Object.assign(new Error(message), { network: true }, extra);
const AUTH_FAILED = () => network('Đăng nhập EWS bị từ chối.', { authenticationFailed: true });

// Một yêu cầu HTTP. Không theo chuyển hướng để thông tin đăng nhập không tới máy khác.
function post(url, agent, headers, body, maxBytes) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(body, 'utf8');
    const req = https.request(url, {
      method: 'POST',
      agent,
      headers: { ...headers, 'Content-Type': 'text/xml; charset=utf-8', 'Content-Length': data.length },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) req.destroy(new Error('Phản hồi EWS vượt giới hạn dung lượng.'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        clearTimeout(deadline);
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      });
      res.on('error', fail);
    });
    const fail = (e) => {
      clearTimeout(deadline);
      reject(Object.assign(e, { network: true }));
    };
    const deadline = setTimeout(() => req.destroy(new Error('Hết thời gian chờ EWS (timeout).')), TOTAL_MS);
    req.setTimeout(IDLE_MS, () => req.destroy(new Error('Hết thời gian chờ EWS (timeout).')));
    req.on('error', fail);
    req.end(data);
  });
}

async function send(settings, body, maxBytes) {
  const url = new URL(settings.ews.url);
  // NTLM xác thực theo kết nối: hai bước phải đi trên cùng một socket.
  const agent = new https.Agent({ keepAlive: true, maxSockets: 1, ...tlsOptions(settings.caCert) });
  try {
    if (settings.ews.auth === 'basic') {
      const user = settings.domain && !/[\\@]/.test(settings.username)
        ? `${settings.domain}\\${settings.username}` : settings.username;
      const authorization = `Basic ${Buffer.from(`${user}:${settings.password}`).toString('base64')}`;
      return await post(url, agent, { Authorization: authorization }, body, maxBytes);
    }
    const { ntlm } = require('httpntlm');
    const options = { ...ntlmNames(settings.username, settings.domain), password: settings.password, workstation: '' };
    const first = await post(url, agent, { Authorization: ntlm.createType1Message(options), Connection: 'keep-alive' }, '', SMALL_RESPONSE);
    const challenge = first.headers['www-authenticate'];
    if (first.status !== 401 || !challenge) throw network(`Máy chủ EWS không yêu cầu NTLM (HTTP ${first.status}).`);
    const message = ntlm.parseType2Message(challenge, () => {}, options);
    if (!message) throw network('Máy chủ EWS không chấp nhận NTLM.', { authenticationFailed: true });
    await new Promise((resolve) => { setImmediate(resolve); });
    return await post(url, agent, { Authorization: ntlm.createType3Message(message, options) }, body, maxBytes);
  } finally {
    agent.destroy();
  }
}

// Trả về {doc, error}; lỗi HTTP, đăng nhập thì ném lỗi kết nối.
async function call(settings, body, maxBytes = SMALL_RESPONSE) {
  const res = await send(settings, body, maxBytes);
  if (res.status === 401) throw AUTH_FAILED();
  if (res.status !== 200 && res.status !== 500) throw network(`Máy chủ EWS trả HTTP ${res.status}.`);
  try {
    return soap.readResponse(res.text);
  } catch {
    throw network(`Phản hồi EWS không đọc được (HTTP ${res.status}).`);
  }
}

const ewsError = (code) => Object.assign(new Error(`EWS báo lỗi ${code}.`), { network: TRANSIENT.test(code), ewsCode: code });

async function request(settings, body, maxBytes) {
  const { doc, error } = await call(settings, body, maxBytes);
  if (error) throw ewsError(error);
  return doc;
}

function compose(options) {
  const MailComposer = require('nodemailer/lib/mail-composer');
  return new Promise((resolve, reject) => {
    new MailComposer(options).compile().build((e, mime) => (e ? reject(e) : resolve(mime)));
  });
}

// Kiểm tra riêng TLS để báo đúng lỗi chứng chỉ trước khi gửi mật khẩu.
function checkTls(settings) {
  const url = new URL(settings.ews.url);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host,
      port: Number(url.port || 443),
      ...(/^[\d.]+$|:/.test(host) ? {} : { servername: host }),
      ...tlsOptions(settings.caCert),
    }, () => { socket.end(); resolve(); });
    socket.setTimeout(20000, () => socket.destroy(new Error('Hết thời gian chờ máy chủ EWS (timeout).')));
    socket.on('error', reject);
  });
}

function createEws(settings) {
  const sync = (state, max) => call(settings, soap.syncFolderItems(settings.mailAddress, state, max));

  async function baseline() {
    let syncState = '';
    for (let i = 0; i < 5000; i += 1) {
      const { doc, error } = await sync(syncState, 512);
      if (error) throw ewsError(error);
      const page = soap.readChanges(doc);
      syncState = page.syncState;
      if (page.last) return { syncState };
    }
    throw network('Hộp thư quá lớn, chưa xác định được vị trí bắt đầu.');
  }

  const session = {
    baseline,
    async list(state) {
      const { doc, error } = await sync(state.syncState, BATCH);
      if (error === 'ErrorInvalidSyncStateData') return { state: await baseline(), items: [], more: false };
      if (error) throw ewsError(error);
      const page = soap.readChanges(doc);
      return { state: { syncState: page.syncState }, items: page.items, more: !page.last };
    },
    async fetch(item) {
      // Base64 lớn hơn MIME khoảng 4/3.
      const max = Math.ceil(settings.maxMessageMb * 1048576 * 1.5) + SMALL_RESPONSE;
      const { doc, error } = await call(settings, soap.getItem(item.id), max);
      if (error === 'ErrorItemNotFound') return null;
      if (error) throw ewsError(error);
      const mime = soap.readMime(doc);
      if (!mime) throw new Error('EWS không trả nội dung MIME.');
      return mime;
    },
    close: async () => {},
  };

  return {
    open: async () => session,
    async send(options) {
      await request(settings, soap.sendMime(await compose(options)));
    },
    checks: [
      ['Kết nối TLS và kiểm tra chứng chỉ', () => checkTls(settings)],
      ['Đăng nhập EWS và mở Hộp thư đến', () => request(settings, soap.getFolder(settings.mailAddress))],
    ],
  };
}

module.exports = { createEws };
