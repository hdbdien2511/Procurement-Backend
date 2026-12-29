// Nhận thư theo cấu hình đã lưu. Không chạy chồng nhau, không giữ giao dịch khi chờ mạng.
const { createHash } = require('crypto');
const { createMailer } = require('./mail-adapter');
const { PROTOCOLS, mailboxKey, shortError } = require('./mail-config');
const { factsFromParsed } = require('./mail-mime');
const { receive } = require('./mail-receive');
const store = require('./mail-store');
const { logSkipped, processInbound } = require('./inbound');

let polling = false;
let lastStart = 0;

async function handle(raw) {
  const { simpleParser } = require('mailparser');
  const fallbackId = `<in-${createHash('sha256').update(raw).digest('hex')}@procurement.local>`;
  await processInbound(factsFromParsed(await simpleParser(raw), fallbackId));
}

async function cycle() {
  let password;
  try {
    const { settings, cursor } = await store.loadForUse();
    password = settings.password;
    if (settings.mode === 'mock') return { ok: true, received: 0, message: 'Chế độ mô phỏng: nạp thư đến bằng chức năng giả lập.' };
    if (!PROTOCOLS.includes(settings.mode)) return { ok: false, received: 0, message: 'Đang tắt kết nối thư.' };
    const session = await createMailer(settings.mode, settings).open();
    let result;
    try {
      result = await receive(session, cursor, {
        key: mailboxKey(settings),
        maxBytes: settings.maxMessageMb * 1048576,
        handle,
        skip: logSkipped,
        save: store.saveCursor,
      });
    } finally {
      await session.close();
    }
    if (result.error) {
      console.error('Mail processing failed:', result.error);
      const message = 'Có thư xử lý lỗi, sẽ thử lại ở lượt sau.';
      await store.saveStatus(false, message, result.received);
      return { ok: false, received: result.received, message };
    }
    await store.saveStatus(true, null, result.received);
    const message = result.baseline
      ? 'Đã kích hoạt: chỉ xử lý thư đến từ thời điểm này.'
      : `Đã xử lý ${result.received} thư.`;
    return { ok: true, received: result.received, message };
  } catch (e) {
    const message = shortError(e, password);
    console.error('Mail poll failed:', message);
    await store.saveStatus(false, message, 0);
    return { ok: false, received: 0, message };
  }
}

async function pollMail() {
  if (polling) return { ok: false, received: 0, message: 'Đang nhận thư, vui lòng thử lại sau.' };
  polling = true;
  lastStart = Date.now();
  try {
    return await cycle();
  } finally {
    polling = false;
  }
}

// Được gọi vài giây một lần; chỉ chạy khi tới chu kỳ đã cấu hình.
async function pollMailIfDue() {
  if (polling) return;
  const settings = await store.load();
  if (!PROTOCOLS.includes(settings.mode) || Date.now() - lastStart < settings.pollSeconds * 1000) return;
  await pollMail();
}

module.exports = { pollMail, pollMailIfDue };
