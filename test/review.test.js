// Quy tắc thuần của cổng rà soát (QT-03). Không cần npm install hay PostgreSQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { aggregate, canEditInWord, canMoveFile, canRemoveFile, eligible, fileSet, relation } = require('../src/modules/review/rules');
const { MAX_FILE_BYTES, checkFile, checkUpload, cleanName } = require('../src/modules/review/file-policy');
const { attachments, codeInSubject, decideInbound, isAutomatic } = require('../src/modules/review/inbound-rules');
const { addBusinessHours, businessDaysBetween, businessHoursBetween, parseHolidays } = require('../src/modules/review/sla');
const { mailSubject, renderTemplate, textToHtml } = require('../src/modules/review/templates');
const { createMailer } = require('../src/modules/review/mail-adapter');
const { signV4 } = require('../src/shared/storage');
const { validateGrant } = require('../src/modules/identity/permissions');

test('hợp đồng chỉ xác nhận ký khi tờ trình liên quan đã ký duyệt', () => {
  const { blocksSigning } = require('../src/modules/review/rules');
  assert.equal(blocksSigning(null), false);
  assert.equal(blocksSigning({ status: 'DAT_YEU_CAU' }), true);
  assert.equal(blocksSigning({ status: 'DA_KY_DUYET' }), false);
});

test('người xác nhận bản ký chỉ thấy hồ sơ đã qua rà soát, không xác nhận hồ sơ của mình', () => {
  const { relation } = require('../src/modules/review/rules');
  const fad = { id: 2, roles: ['FAD_BUDGET'], permissions: ['review.confirm'] };
  assert.equal(relation(fad, 1, 'TO_TRINH', [], 'DANG_REVIEW').canView, false);
  assert.equal(relation(fad, 1, 'TO_TRINH', [], 'DAT_YEU_CAU').confirmer, true);
  assert.equal(relation(fad, 2, 'TO_TRINH', [], 'DAT_YEU_CAU').confirmer, false);
});

test('xem trước luồng: mỗi loại hồ sơ có phần rà soát và SLA', () => {
  const { DOC_CODES, REQUIRED_PARTS, SLA_HOURS } = require('../src/modules/review/rules');
  for (const code of DOC_CODES) assert.ok(REQUIRED_PARTS[code].length && SLA_HOURS[code] > 0, code);
});

test('tổng hợp kết luận (mục 4.1, AC-07, AC-08)', () => {
  assert.equal(aggregate(['DAT', 'DANG_XEM']), 'DANG_REVIEW');
  assert.equal(aggregate(['BO_SUNG', 'CHO_NHAN']), 'DANG_REVIEW');
  assert.equal(aggregate(['TU_CHOI', 'CHO_NHAN']), 'TU_CHOI');
  assert.equal(aggregate(['TU_CHOI', 'BO_SUNG']), 'TU_CHOI');
  assert.equal(aggregate(['DAT', 'BO_SUNG']), 'CHO_BO_SUNG');
  assert.equal(aggregate(['DAT', 'DAT']), 'DAT_YEU_CAU');
  assert.equal(aggregate(['DAT', 'DA_DONG']), 'DANG_REVIEW');
  assert.equal(aggregate([]), 'DANG_REVIEW');
});

const person = (id, roles, permissions) => ({ id, roles, permissions });

test('phiếu tài chính theo loại hồ sơ, không tự rà soát (BR-08, AC-11)', () => {
  const checker = person(1, ['FAD_CHECKER_1'], ['review.finance']);
  const accountant = person(2, ['FAD_ACCOUNTANT'], ['review.finance']);
  assert.ok(eligible(checker, 'FINANCE', 'TO_TRINH'));
  assert.ok(!eligible(checker, 'FINANCE', 'HOP_DONG'));
  assert.ok(eligible(accountant, 'FINANCE', 'PHU_LUC'));
  assert.ok(!eligible(accountant, 'LEGAL', 'HOP_DONG'));
  assert.ok(!eligible({ ...checker, isSystem: true }, 'FINANCE', 'TO_TRINH'));
  const own = relation(person(1, ['FAD_CHECKER_1'], ['review.finance', 'review.coordinate', 'review.audit']), 1, 'TO_TRINH', [{ part: 'FINANCE' }]);
  assert.deepEqual(own, { isRequester: true, coordinator: false, auditor: false, reviewer: false, confirmer: false, canView: true });
  assert.ok(!relation(person(3, ['REQUESTER'], ['review.submit']), 1, 'TO_TRINH', [{ part: 'FINANCE' }]).canView);
});

test('bộ tệp của vòng mang theo bản mới nhất của từng tên', () => {
  const f = (id, name, round, kind = 'REQUESTER') => ({ id, name, round, kind });
  const files = [f(1, 'A.pdf', 1), f(2, 'b.pdf', 1), f(3, 'a.pdf', 2), f(4, 'b.pdf', 1, 'REVIEWER')];
  assert.deepEqual(fileSet(files, 2).map((x) => x.id).sort(), [2, 3]);
  assert.deepEqual(fileSet(files, 1).map((x) => x.id).sort(), [1, 2]);
});

// ZIP tối thiểu (chỉ header và danh mục cuối), đủ cho việc kiểm tra tên mục.
function zip(names, flags = 0) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const name of names) {
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(flags, 8);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, n);
    central.push(entry, n);
    offset += 30 + n.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const docx = ['[Content_Types].xml', 'word/document.xml'];
const code = (name, data) => checkFile(name, data)?.code || null;

test('chính sách tệp (mục 6, AC-03)', () => {
  assert.equal(code('a.pdf', Buffer.from('%PDF-1.7\nnội dung')), null);
  const ole = Buffer.from('d0cf11e0a1b11ae1', 'hex');
  assert.equal(code('a.msg', Buffer.concat([ole, Buffer.from('__substg1.0_0037001F', 'utf16le')])), null);
  assert.equal(code('a.msg', Buffer.concat([ole, Buffer.alloc(32)])), 'FILE_CONTENT');
  assert.equal(code('a.docx', zip(docx)), null);
  assert.equal(code('A.XLSX', zip(['[Content_Types].xml', 'xl/workbook.xml'])), null);
  for (const name of ['a.exe', 'a.xlsm', 'a.doc', 'a.zip', 'a']) assert.equal(code(name, zip(docx)), 'FILE_TYPE', name);
  assert.equal(code('a.pdf', Buffer.from('%PDF-1.7 trailer << /Encrypt 5 0 R >>')), 'FILE_ENCRYPTED');
  assert.equal(code('a.pdf', zip(docx)), 'FILE_CONTENT');
  // Office đặt mật khẩu là tệp OLE.
  assert.equal(code('a.docx', Buffer.from('d0cf11e0a1b11ae1000000000000000000000000000000', 'hex')), 'FILE_CONTENT');
  assert.equal(code('a.docx', zip([...docx, 'word/vbaProject.bin'])), 'FILE_MACRO');
  assert.equal(code('a.docx', zip(docx, 1)), 'FILE_ENCRYPTED');
  assert.equal(code('a.docx', zip(['readme.txt'])), 'FILE_CONTENT');
  assert.equal(code('a.xlsx', zip(docx)), 'FILE_CONTENT');
  assert.equal(code('a.pdf', Buffer.alloc(MAX_FILE_BYTES + 1)), 'FILE_TOO_LARGE');
});

test('giới hạn cả lần gửi và tên tệp', () => {
  const big = Buffer.alloc(MAX_FILE_BYTES);
  big.write('%PDF-');
  assert.equal(checkUpload([{ name: 'a.pdf', data: big }, { name: 'b.pdf', data: big }]), null);
  assert.equal(checkUpload([1, 2, 3].map((i) => ({ name: `${i}.pdf`, data: big }))).code, 'FILE_TOO_LARGE');
  const small = Buffer.from('%PDF-1');
  assert.equal(checkUpload([{ name: 'a.pdf', data: small }, { name: 'A.pdf', data: small }]).code, 'FILE_DUPLICATE');
  assert.equal(checkUpload([]).code, 'FILE_REQUIRED');
  assert.equal(cleanName('..\\..//etc/a\u0000b\u202E.pdf'), 'ab.pdf');
});

test('thứ tự xử lý thư đến (mục 5, AC-04, AC-05)', () => {
  const ok = { authenticated: true, activeUser: true, thread: 'NONE', canSubmit: true, hasFiles: true };
  const d = (x) => decideInbound({ ...ok, ...x });
  assert.equal(d({ duplicate: true, auto: true }), 'DUPLICATE');
  assert.equal(d({ auto: true, authenticated: false }), 'IGNORED_AUTO');
  assert.equal(d({ authenticated: false }), 'QUARANTINED');
  assert.equal(d({ activeUser: false, thread: 'UNKNOWN_CODE' }), 'QUARANTINED');
  assert.equal(d({ thread: 'UNKNOWN_CODE' }), 'TRIAGE');
  assert.equal(d({}), 'CREATED');
  assert.equal(d({ hasFiles: false }), 'GUIDANCE');
  assert.equal(d({ canSubmit: false }), 'TRIAGE');
  assert.equal(d({ filesError: 'FILE_TYPE' }), 'REJECTED_FILE');
  const thread = { thread: 'MATCHED', member: true };
  assert.equal(d({ ...thread, member: false, filesError: 'X' }), 'TRIAGE');
  assert.equal(d({ ...thread, caseClosed: true }), 'CLOSED_CASE');
  assert.equal(d({ ...thread, hasFiles: false }), 'NOTE');
  assert.equal(d(thread), 'ATTACHED');
});

test('nhận diện thư tự động, mã hồ sơ, ảnh chữ ký', () => {
  const mail = { from: 'a@example.test', subject: 'Hồ sơ' };
  assert.ok(!isAutomatic(mail, 'cong@example.test'));
  assert.ok(isAutomatic({ ...mail, autoSubmitted: true }));
  assert.ok(isAutomatic({ ...mail, subject: 'Automatic reply: Hồ sơ' }));
  assert.ok(isAutomatic({ ...mail, from: 'MAILER-DAEMON@example.test' }));
  assert.ok(isAutomatic({ ...mail, from: 'Cong@example.test' }, 'cong@example.test'));
  assert.equal(codeInSubject('RE: [rev-2026-0012] tờ trình'), 'REV-2026-0012');
  assert.equal(codeInSubject('Tờ trình'), null);
  assert.deepEqual(attachments([{ name: 'image001.png' }, { name: 'a.pdf' }]).map((f) => f.name), ['a.pdf']);
});

// Giờ Việt Nam sang UTC.
const vn = (text) => new Date(`${text}+07:00`);

test('SLA theo giờ làm việc (BR-10)', () => {
  // 2026-12-28 là Thứ Hai.
  assert.deepEqual(addBusinessHours(vn('2026-12-28T11:00:00'), 2), vn('2026-12-28T14:00:00'));
  assert.deepEqual(addBusinessHours(vn('2026-12-28T08:00:00'), 8), vn('2026-12-28T17:00:00'));
  assert.deepEqual(addBusinessHours(vn('2026-12-25T16:00:00'), 2), vn('2026-12-28T09:00:00'));
  assert.deepEqual(addBusinessHours(vn('2026-12-26T10:00:00'), 1), vn('2026-12-28T09:00:00'));
  const holidays = parseHolidays('2027-01-01, sai, 2027-04-30');
  assert.equal(holidays.size, 2);
  assert.deepEqual(addBusinessHours(vn('2026-12-31T16:00:00'), 2, holidays), vn('2027-01-04T09:00:00'));
  assert.equal(businessHoursBetween(vn('2026-12-28T11:00:00'), vn('2026-12-28T14:00:00')), 2);
  assert.equal(businessHoursBetween(vn('2026-12-25T16:00:00'), vn('2026-12-28T09:00:00')), 2);
  assert.equal(businessHoursBetween(vn('2026-12-28T10:00:00'), vn('2026-12-28T09:00:00')), 0);
  assert.equal(businessDaysBetween(vn('2026-12-21T09:00:00'), vn('2026-12-28T09:00:00')), 5);
});

test('mẫu thư mã hóa ký tự khi đưa vào HTML', () => {
  const vars = { Ten_Nguoi_Gui: '<b>"A" & B</b>' };
  assert.equal(renderTemplate('Chào {{Ten_Nguoi_Gui}} {{La}}', vars, { html: true }),
    'Chào &lt;b&gt;&quot;A&quot; &amp; B&lt;/b&gt; {{La}}');
  assert.equal(renderTemplate('{{Ten_Nguoi_Gui}}', vars), vars.Ten_Nguoi_Gui);
  assert.equal(renderTemplate('{{constructor}}', vars), '{{constructor}}');
  assert.equal(textToHtml('a<\nb'), 'a&lt;<br>\nb');
  assert.equal(mailSubject('Kết quả\r\nBcc: x', 'REV-2026-0001'), '[REV-2026-0001] Kết quả Bcc: x');
});

test('MAIL_MODE: off không gửi, ews và giá trị lạ báo lỗi ngay', () => {
  assert.equal(createMailer('off').canSend, false);
  assert.equal(createMailer('mock').canSend, true);
  assert.throws(() => createMailer('ews'), /chưa được cài đặt/);
  assert.throws(() => createMailer('smtp'), /không hợp lệ/);
});

// Ví dụ GET Object trong tài liệu AWS Signature Version 4.
test('SigV4 khớp ví dụ công bố của AWS', () => {
  const headers = signV4({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    headers: { Range: 'bytes=0-9' },
    payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    accessKey: 'AKIAIOSFODNN7EXAMPLE',
    secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    date: new Date('2013-05-24T00:00:00Z'),
  });
  assert.match(headers.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('migration 015: quyền theo vai trò đúng thỏa thuận', () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/015_review.sql'), 'utf8');
  const grants = {};
  for (const [, permission, list] of sql.matchAll(/\('(review\.[a-z]+)', ARRAY\[([^\]]+)\]\)/g)) {
    grants[permission] = list.match(/[A-Z_0-9]+/g);
    assert.equal(validateGrant([permission]), null);
  }
  assert.deepEqual(grants['review.finance'], ['FAD_CHECKER_1', 'FAD_ACCOUNTANT']);
  assert.deepEqual(grants['review.legal'], ['LEGAL_REVIEWER']);
  assert.deepEqual(grants['review.coordinate'], ['REVIEW_LEAD']);
  assert.deepEqual(grants['review.audit'], ['INTERNAL_AUDITOR']);
  assert.equal(grants['review.submit'].length, 8);
  assert.ok(!Object.values(grants).flat().some((r) => ['ADMIN', 'SUPER_ADMIN'].includes(r)));
});

test('gỡ tệp: chỉ người tải lên, trước khi tệp được dùng', () => {
  const kase = { status: 'DANG_REVIEW', round: 2, requesterId: 1 };
  const mine = { id: 5, uploadedBy: 1, kind: 'REQUESTER', round: 2, visibility: 'SHARED' };
  assert.ok(canRemoveFile(1, kase, mine, [], 2));
  assert.ok(!canRemoveFile(2, kase, mine, [], 2), 'người khác');
  assert.ok(!canRemoveFile(1, kase, mine, [], 1), 'tệp đề xuất cuối cùng');
  assert.ok(!canRemoveFile(1, kase, { ...mine, round: 1 }, [], 2), 'vòng cũ');
  assert.ok(!canRemoveFile(1, kase, mine, [{ round: 2, valid: true, fileIds: [] }], 2), 'vòng đã có kết luận');
  assert.ok(!canRemoveFile(1, { ...kase, status: 'DA_KY_DUYET' }, mine, [], 2), 'hồ sơ đã kết thúc');
  const note = { id: 7, uploadedBy: 3, kind: 'REVIEWER', round: 1, visibility: 'INTERNAL' };
  assert.ok(canRemoveFile(3, kase, note, [], 2));
  assert.ok(!canRemoveFile(3, kase, note, [{ round: 1, valid: false, fileIds: [7] }], 2), 'đã trả kèm kết luận');
  const signed = { id: 9, uploadedBy: 1, kind: 'SIGNED', round: 2, visibility: 'SHARED' };
  assert.ok(canRemoveFile(1, { ...kase, status: 'DAT_YEU_CAU' }, signed, [], 2));
  assert.ok(!canRemoveFile(1, { ...kase, status: 'DA_KY_DUYET' }, signed, [], 2), 'bản ký đã xác nhận');
});

test('sửa bằng Word: chỉ người rà soát, hồ sơ còn mở, tệp Word hoặc Excel chưa ký', () => {
  const rel = { reviewer: true };
  const kase = { status: 'DANG_REVIEW' };
  const file = { name: 'Hợp đồng.DOCX', kind: 'REQUESTER' };
  assert.ok(canEditInWord(rel, kase, file));
  assert.ok(canEditInWord(rel, kase, { name: 'bảng giá.xlsx', kind: 'REVIEWER' }));
  assert.ok(!canEditInWord({ reviewer: false }, kase, file), 'người đề xuất');
  assert.ok(!canEditInWord(rel, { status: 'DAT_YEU_CAU' }, file), 'đã qua rà soát');
  assert.ok(!canEditInWord(rel, kase, { name: 'báo giá.pdf', kind: 'REQUESTER' }), 'PDF');
  assert.ok(!canEditInWord(rel, kase, { name: 'a.docx', kind: 'SIGNED' }), 'bản ký');
});

test('chuyển tệp yêu cầu và liên quan: chỉ tệp đề xuất, hồ sơ còn mở', () => {
  const open = { status: 'DANG_REVIEW' };
  assert.ok(canMoveFile({ isRequester: true }, open, { kind: 'REQUESTER' }));
  assert.ok(canMoveFile({ reviewer: true }, open, { kind: 'REQUESTER' }));
  assert.ok(!canMoveFile({ reviewer: true }, open, { kind: 'REVIEWER' }), 'bản góp ý');
  assert.ok(!canMoveFile({ isRequester: true }, { status: 'DAT_YEU_CAU' }, { kind: 'REQUESTER' }), 'đã qua rà soát');
  assert.ok(!canMoveFile({}, open, { kind: 'REQUESTER' }), 'người chỉ xem');
});
