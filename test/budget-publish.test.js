const test = require('node:test');
const assert = require('node:assert/strict');
const { decisionError } = require('../src/modules/budget/cycle-rules');
const { buildWorksheet } = require('../src/modules/budget/worksheet-rules');
const { messageOptions } = require('../src/modules/review/mail-mime');

const request = { by: 1, divisions: ['ITD'] };

test('phát hành cần hai người', () => {
  assert.equal(decisionError(request, 1, 'approve').code, 'SAME_PERSON');
  assert.equal(decisionError(request, 2, 'approve'), null);
  assert.equal(decisionError(null, 2, 'approve').code, 'NO_REQUEST');
});

test('trả lại cần lý do, người trình tự rút lại thì không', () => {
  assert.equal(decisionError(request, 2, 'reject', '').code, 'REASON_REQUIRED');
  assert.equal(decisionError(request, 2, 'reject', 'thiếu số'), null);
  assert.equal(decisionError(request, 1, 'reject', ''), null);
});

const reference = {
  months: 11,
  rows: [{ costCode: 'SW_1.1', costName: 'Bản quyền <A&B>', budgetLevel: '=1+1', expenseType: 'BAU', actual: 100, adjust: 5, original: 200 }],
};

test('tệp tổng hợp có số năm trước, cột điền để trống và không tạo công thức', () => {
  const file = buildWorksheet({ year: 2027, division: 'ITD' }, reference, new Map());
  assert.equal(file.name, 'ngan-sach-ITD-2027.xlsx');
  assert.equal(file.data.readUInt32LE(0), 0x04034b50);
  const xml = file.data.toString('utf8');
  assert.match(xml, /Actual 2026 \(11T\)/);
  assert.match(xml, /Budget 2027 đề xuất \(VND\)/);
  assert.match(xml, /Bản quyền &lt;A&amp;B&gt;/);
  assert.match(xml, /<v>205<\/v>/);
  assert.doesNotMatch(xml, /<f>/);
  assert.doesNotMatch(xml, /FAD chuẩn bị/);
  assert.match(buildWorksheet({ year: 2027, division: 'ITD' }, reference, new Map([['SW_1.1', 7]])).data.toString('utf8'), /FAD chuẩn bị 2027/);
});

test('thư giữ tệp đính kèm khi gửi', () => {
  const attachments = [{ filename: 'a.xlsx', content: Buffer.from('x') }];
  assert.equal(messageOptions({ mailAddress: 'a@b.c' }, { to: 'd@e.f', attachments }).attachments, attachments);
});

test('phát hành thẳng chỉ khi mọi Phòng ban đã gỡ bước phê duyệt phát hành', () => {
  const { releasesDirectly } = require('../src/modules/budget/cycle-rules');
  assert.equal(releasesDirectly({ ITD: { publishOff: true } }), true);
  assert.equal(releasesDirectly({ ITD: { publishOff: true }, HR: {} }), false);
  assert.equal(releasesDirectly({}), false);
});
