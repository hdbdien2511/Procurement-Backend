// Kết nối Exchange: quy tắc thuần. Không cần npm install, PostgreSQL hay máy chủ thư.
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../src/modules/review/mail-config');
const { factsFromParsed, messageOptions } = require('../src/modules/review/mail-mime');
const soap = require('../src/modules/review/mail-soap');
const { receive } = require('../src/modules/review/mail-receive');
const { createMailer } = require('../src/modules/review/mail-adapter');

const form = {
  mode: 'imap_smtp', mailAddress: 'cong@example.test', username: 'svc', domain: 'HSC', password: 'mat-khau',
  imap: { host: 'mail.example.test', port: 993, security: 'tls' },
  smtp: { host: 'mail.example.test', port: 587, security: 'starttls' },
  ews: { url: '', auth: 'ntlm' },
};
const parse = (extra, options) => rules.parseSettings({ ...form, ...extra }, options);

test('mặc định theo MAIL_MODE, chỉ nhận off hoặc mock', () => {
  assert.equal(rules.defaults({ mailMode: 'mock' }).mode, 'mock');
  assert.equal(rules.defaults({ mailMode: 'ews' }).mode, 'off');
  assert.deepEqual(rules.defaults().imap, { host: '', port: 993, security: 'tls' });
  assert.equal(rules.effectiveMode('mock', false), 'off');
});

test('kiểm tra cấu hình', () => {
  assert.equal(parse({}).value.pollSeconds, 60);
  assert.equal(parse({}).value.maxMessageMb, 70);
  const bad = [
    { mode: 'smtp' }, { mode: 'mock' }, { mailAddress: 'sai' }, { username: '' }, { pollSeconds: 29 }, { maxMessageMb: 101 },
    { imap: { host: 'https://mail' } }, { smtp: { host: '' } }, { mode: 'ews' }, { ews: { url: 'http://mail/EWS/Exchange.asmx' } },
    { ews: { url: 'https://u:p@mail/EWS/Exchange.asmx' } }, { caCert: '-----BEGIN PRIVATE KEY-----' }, { password: 5 },
  ];
  for (const extra of bad) assert.ok(parse(extra).error, JSON.stringify(extra));
  assert.ok(parse({ mode: 'mock' }, { mockAllowed: true }).value);
  assert.ok(rules.parseSettings({ mode: 'off' }).value);
});

test('đổi máy chủ hoặc tài khoản thì không dùng lại mật khẩu đã lưu', () => {
  const stored = parse({}).value;
  const pick = (next, typed = '', hasStored = true) => rules.passwordChoice({ stored, hasStored, next, typed });
  assert.equal(pick(stored).use, 'stored');
  assert.equal(pick({ ...stored, pollSeconds: 120, mailAddress: 'khac@example.test' }).use, 'stored');
  const changes = [
    { username: 'khac' }, { domain: '' }, { caCert: 'x' }, { ews: { url: 'https://evil.test/', auth: 'ntlm' } },
    { imap: { ...stored.imap, host: 'evil.test' } }, { imap: { ...stored.imap, port: 143 } },
    { smtp: { ...stored.smtp, security: 'tls' } },
  ];
  for (const c of changes) {
    assert.equal(pick({ ...stored, ...c }).error.code, 'PASSWORD_REQUIRED', JSON.stringify(c));
    assert.equal(pick({ ...stored, ...c }, 'moi').use, 'typed');
  }
  assert.equal(pick(stored, '', false).error.code, 'PASSWORD_REQUIRED');
  assert.equal(pick({ ...stored, mode: 'off' }, '', false).use, 'none');
});

test('mã hóa mật khẩu AES-256-GCM', () => {
  const secret = 's'.repeat(32);
  const a = rules.encrypt('Mật khẩu 1!', secret);
  assert.notEqual(a, rules.encrypt('Mật khẩu 1!', secret));
  assert.ok(!a.includes('Mật'));
  assert.equal(rules.decrypt(a, secret), 'Mật khẩu 1!');
  assert.throws(() => rules.decrypt(a, 'k'.repeat(32)), /nhập lại/);
  assert.throws(() => rules.decrypt(`${a.slice(0, -4)}AAA=`, secret), /nhập lại/);
  assert.throws(() => rules.encrypt('x', 'ngan'), /MAIL_SECRET_KEY/);
});

test('tên đăng nhập và thông báo lỗi không lộ mật khẩu', () => {
  assert.deepEqual(rules.loginNames('svc', 'HSC'), { imap: 'HSC\\svc', smtp: 'HSC\\svc' });
  assert.deepEqual(rules.loginNames('svc\\cong', 'HSC'), { imap: 'HSC\\svc\\cong', smtp: 'HSC\\svc' });
  assert.deepEqual(rules.loginNames('svc@hsc.test', 'HSC'), { imap: 'svc@hsc.test', smtp: 'svc@hsc.test' });
  assert.deepEqual(rules.ntlmNames('HSC\\svc', ''), { domain: 'HSC', username: 'svc' });
  assert.ok(!rules.shortError(new Error('bad bi-mat here'), 'bi-mat').includes('bi-mat'));
  assert.match(rules.shortError({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'x' }), /Chứng chỉ/);
  assert.match(rules.shortError({ authenticationFailed: true, message: 'x' }), /Đăng nhập/);
});

const header = (key, value) => ({ key, line: `${key}: ${value}` });
const parsed = (...lines) => ({
  from: { value: [{ address: 'an@hsc.test' }] },
  subject: 'Re: [REV-2026-0001]',
  text: 'Nội dung',
  messageId: '<a@b>',
  inReplyTo: '<c@d>',
  references: '<e@f> <c@d>',
  headerLines: [header('from', 'an@hsc.test'), ...lines],
  attachments: [{ filename: 'a.pdf', content: Buffer.from('x') }, { content: Buffer.from('y') },
    { filename: 'smime.p7s', contentType: 'application/pkcs7-signature', content: Buffer.from('z') }],
});

test('ánh xạ header: xác thực nội bộ và thư tự động', () => {
  const auth = header('x-ms-exchange-organization-authas', 'Internal');
  const facts = factsFromParsed(parsed(auth), 'x');
  assert.equal(facts.authenticated, true);
  assert.equal(facts.autoSubmitted, false);
  assert.deepEqual(facts.references, ['<e@f>', '<c@d>']);
  assert.deepEqual(facts.files.map((f) => f.name), ['a.pdf']);
  assert.equal(factsFromParsed(parsed(), 'x').authenticated, false);
  assert.equal(factsFromParsed(parsed(auth, auth), 'x').authenticated, false);
  assert.equal(factsFromParsed(parsed(header('x-ms-exchange-organization-authas', 'Anonymous')), 'x').authenticated, false);
  assert.equal(factsFromParsed(parsed(auth, header('from', 'gia@hsc.test')), 'x').authenticated, false);
  assert.equal(factsFromParsed({ headerLines: [] }, '<fallback>').messageId, '<fallback>');
  const auto = (line) => factsFromParsed(parsed(line), 'x').autoSubmitted;
  assert.equal(auto(header('auto-submitted', 'auto-replied')), true);
  assert.equal(auto(header('auto-submitted', 'no')), false);
  assert.equal(auto(header('precedence', 'bulk')), true);
  assert.equal(auto(header('content-type', 'multipart/report; report-type=delivery-status')), true);
  assert.equal(auto(header('x-auto-response-suppress', 'All')), false);
});

test('thư đi giữ From, Reply-To, Message-ID và chuỗi thư', () => {
  const m = messageOptions({ mailAddress: 'cong@hsc.test' }, {
    to: 'an@hsc.test', subject: 's', text: 't', messageId: '<rev-1@procurement.local>', inReplyTo: '<a@b>', autoSubmitted: true,
  });
  assert.equal(m.from, 'cong@hsc.test');
  assert.equal(m.replyTo, 'cong@hsc.test');
  assert.equal(m.messageId, '<rev-1@procurement.local>');
  assert.equal(m.references, '<a@b>');
  assert.equal(m.headers['Auto-Submitted'], 'auto-generated');
});

test('SOAP: mã hóa XML và phiên bản Exchange 2016', () => {
  const xml = soap.syncFolderItems('a&b<c>"@x.test', 'st<ate>', 10);
  assert.ok(xml.includes('Version="Exchange2016"'));
  assert.ok(xml.includes('a&amp;b&lt;c&gt;&quot;@x.test'));
  assert.ok(xml.includes('<m:SyncState>st&lt;ate&gt;</m:SyncState>'));
  assert.ok(soap.getItem('"/><x').includes('Id="&quot;/&gt;&lt;x"'));
  assert.ok(soap.sendMime(Buffer.from('MIME')).includes('MessageDisposition="SendOnly"'));
  assert.equal(soap.parseXml(`<a v="${soap.escapeXml('1&"2')}"/>`).children[0].attrs.v, '1&"2');
  assert.throws(() => soap.parseXml('<a><b></a>'), /XML/);
  assert.throws(() => soap.parseXml('<!DOCTYPE a><a/>'), /XML/);
});

const response = (inner, code = 'NoError') => `<?xml version="1.0"?><s:Envelope xmlns:s="urn:s"><s:Body><m:R>
  <m:M ResponseClass="Success"><m:ResponseCode>${code}</m:ResponseCode>${inner}</m:M></m:R></s:Body></s:Envelope>`;

test('SOAP: đọc phản hồi đồng bộ và nội dung MIME', () => {
  const changes = `<m:SyncState>abc==</m:SyncState><m:IncludesLastItemInRange>false</m:IncludesLastItemInRange><m:Changes>
    <t:Create><t:Message><t:ItemId Id="I1" ChangeKey="k"/><t:Subject>A &amp; B &#x1EC7;</t:Subject><t:Size>120</t:Size></t:Message></t:Create>
    <t:Update><t:Message><t:ItemId Id="I2"/></t:Message></t:Update>
    <t:ReadFlagChange><t:ItemId Id="I3"/></t:ReadFlagChange></m:Changes>`;
  const { doc, error } = soap.readResponse(response(changes));
  assert.equal(error, null);
  assert.deepEqual(soap.readChanges(doc), {
    syncState: 'abc==', last: false, items: [{ id: 'I1', size: 120, subject: 'A & B ệ', from: '' }],
  });
  const mime = soap.readResponse(response(`<m:Items><t:Message><t:MimeContent CharacterSet="UTF-8">${Buffer.from('Subject: x').toString('base64')}</t:MimeContent></t:Message></m:Items>`));
  assert.equal(soap.readMime(mime.doc).toString(), 'Subject: x');
  assert.equal(soap.readResponse(response('', 'ErrorItemNotFound')).error, 'ErrorItemNotFound');
});

// Hộp thư giả: thư là số thứ tự tăng dần.
function mailbox(items) {
  const log = { handled: [], skipped: [], cursor: null };
  const session = {
    baseline: async () => ({ last: items.length ? items[items.length - 1].id : 0 }),
    list: async ({ last }) => {
      const found = items.filter((i) => i.id > last);
      return { state: { last: found.length ? found[found.length - 1].id : last }, items: found, more: false };
    },
    fetch: async (i) => Buffer.from(String(i.id)),
  };
  const run = (options = {}, key = 'k') => receive(session, log.cursor, {
    key,
    maxBytes: 100,
    handle: async (raw) => {
      if (options.fail === Number(raw)) throw new Error('boom');
      log.handled.push(Number(raw));
    },
    skip: async (i) => { log.skipped.push(i.id); },
    save: async (c) => { log.cursor = structuredClone(c); },
  });
  return { items, log, run, session };
}

test('nhận thư: bỏ qua thư cũ khi kích hoạt hoặc đổi hộp thư, thư quá lớn không tải', async () => {
  const box = mailbox([{ id: 1, size: 1 }]);
  assert.equal((await box.run()).baseline, true);
  box.items.push({ id: 2, size: 1 }, { id: 3, size: 500 });
  box.session.fetch = async (i) => { assert.notEqual(i.id, 3); return Buffer.from(String(i.id)); };
  assert.equal((await box.run()).received, 1);
  assert.deepEqual(box.log.handled, [2]);
  assert.deepEqual(box.log.skipped, [3]);
  box.items.push({ id: 4, size: 1 });
  assert.equal((await box.run({}, 'khac')).baseline, true);
  assert.deepEqual(box.log.handled, [2]);
});

test('nhận thư: lỗi thì thử lại 3 lần rồi bỏ qua; lỗi mạng không tính', async () => {
  const box = mailbox([]);
  await box.run();
  box.items.push({ id: 1, size: 1 }, { id: 2, size: 1 });
  for (let i = 0; i < 3; i += 1) assert.ok((await box.run({ fail: 1 })).error);
  assert.deepEqual(box.log.handled, []);
  assert.equal((await box.run({ fail: 1 })).error, null);
  assert.deepEqual([box.log.skipped, box.log.handled], [[1], [2]]);

  box.items.push({ id: 3, size: 1 });
  box.session.fetch = async () => { throw Object.assign(new Error('mất mạng'), { network: true }); };
  for (let i = 0; i < 6; i += 1) await assert.rejects(box.run(), /mất mạng/);
  assert.equal(box.log.cursor.retries, 0);
  assert.deepEqual(box.log.cursor.pending.map((i) => i.id), [3]);
});

test('chế độ giao thức cần cấu hình, chưa nạp thư viện khi chưa dùng', () => {
  assert.throws(() => createMailer('imap_smtp'), /chưa được cài đặt/);
  assert.equal(createMailer('ews', { ...parse({}).value, password: 'x' }).checks.length, 2);
  assert.equal(createMailer('imap_smtp', { ...parse({}).value, password: 'x' }).canSend, true);
});
