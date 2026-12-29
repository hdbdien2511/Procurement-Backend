// Trang quản trị kết nối Exchange. Chỉ cấu hình và trạng thái, không có nội dung thư hay hồ sơ.
const { randomUUID } = require('crypto');
const { requirePermission } = require('../identity/index');
const { audit } = require('../audit/index');
const { pool } = require('../../shared/db');
const { HttpError, h } = require('../../shared/http');
const { createMailer } = require('./mail-adapter');
const { EMAIL, shortError } = require('./mail-config');
const { pollMail } = require('./mail-poll');
const store = require('./mail-store');
const { textToHtml } = require('./templates');

const configure = requirePermission('mail.configure');
const BASE = '/mail-settings';

async function runChecks(mailer) {
  const steps = [];
  for (const [name, run] of mailer.checks) {
    try {
      await run();
      steps.push({ name, ok: true, message: 'Thành công.' });
    } catch (e) {
      steps.push({ name, ok: false, message: e.message });
    }
  }
  if (!steps.length) steps.push({ name: 'Cấu hình', ok: true, message: 'Chế độ này không kết nối máy chủ thư.' });
  return steps;
}

async function testSend(to) {
  let password;
  try {
    const { settings } = await store.loadForUse();
    password = settings.password;
    const mailer = createMailer(settings.mode, settings);
    if (!mailer.canSend) return { ok: false, message: 'Đang tắt kết nối thư.' };
    const text = 'Thư thử kết nối từ hệ thống eProcurement. Không cần trả lời.';
    await mailer.send({
      to, subject: '[eProcurement] Thư thử kết nối', text, html: textToHtml(text),
      messageId: `<test-${randomUUID()}@procurement.local>`, autoSubmitted: true,
    });
    return { ok: true, message: settings.mode === 'mock' ? 'Chế độ mô phỏng: không gửi thư thật.' : `Đã gửi thư thử tới ${to}.` };
  } catch (e) {
    return { ok: false, message: shortError(e, password) };
  }
}

function registerMailRoutes(router) {
  router.get(BASE, configure, h(async (_req, res) => {
    res.json(await store.view());
  }));

  router.put(BASE, configure, h(async (req, res) => {
    await store.save(req.user.id, req.body);
    res.json({ ok: true });
  }));

  router.post(`${BASE}/test`, configure, h(async (req, res) => {
    const settings = await store.formSettings(req.body);
    const steps = await runChecks(createMailer(settings.mode, settings));
    res.json({ ok: steps.every((s) => s.ok), steps });
  }));

  router.post(`${BASE}/test-send`, configure, h(async (req, res) => {
    const to = String(req.body?.to || '').trim();
    if (to.length > 320 || !EMAIL.test(to)) throw new HttpError(400, 'VALIDATION', 'Địa chỉ nhận không hợp lệ.');
    const result = await testSend(to);
    await audit(pool, req.user.id, 'REVIEW_MAIL_TEST', 'review_mail_settings', 1, null, { to, ok: result.ok });
    res.json(result);
  }));

  router.post(`${BASE}/poll`, configure, h(async (_req, res) => {
    res.json(await pollMail());
  }));
}

module.exports = { registerMailRoutes };
