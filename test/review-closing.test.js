// Cổng chặn trước khi trình duyệt và làm sạch tệp Word gửi nhà cung cấp.
require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const { blockers } = require('../src/modules/review/closing');
const { leftovers, readZip, stripAuthors, writeZip } = require('../src/modules/review/docx-clean');
const { docxLines } = require('../src/modules/review/compare');

const part = (over = {}) => ({ part: 'FINANCE', status: 'DAT', baselineConfirmed: true, ...over });
const codes = (input) => blockers({ parts: [part()], open: 0, source: null, ...input }).map((b) => b.code);

test('hợp đồng phải chốt bản và đủ xác nhận, tờ trình thì không', () => {
  assert.deepEqual(codes({ kase: { docType: 'TO_TRINH' } }), []);
  assert.deepEqual(codes({ kase: { docType: 'HOP_DONG' } }), ['BASELINE']);
  assert.deepEqual(codes({ kase: { docType: 'HOP_DONG', baselineFileId: 1 }, parts: [part({ baselineConfirmed: false })] }), ['CONFIRM']);
  assert.deepEqual(codes({ kase: { docType: 'HOP_DONG', baselineFileId: 1 } }), []);
});

test('trao đổi còn mở chặn trình duyệt và chỉ nó được điều phối vượt', () => {
  const found = blockers({ kase: { docType: 'HOP_DONG' }, parts: [part({ status: 'DANG_XEM' })], open: 2, source: { code: 'REV-1', status: 'CHO_DUYET' } });
  assert.deepEqual(found.map((b) => b.code), ['PARTS', 'BASELINE', 'THREADS', 'SOURCE']);
  assert.deepEqual(found.filter((b) => b.overridable).map((b) => b.code), ['THREADS']);
});

const entry = (name, text) => ({ name, data: Buffer.from(text) });
const doc = (body) => entry('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);

test('tệp còn chú thích, Track Changes hoặc chữ ẩn thì không xuất', () => {
  assert.deepEqual(leftovers([doc('<w:p><w:r><w:t>sạch</w:t></w:r></w:p>')]), []);
  assert.equal(leftovers([doc('<w:p><w:ins w:author="a"><w:r><w:t>x</w:t></w:r></w:ins></w:p>')]).length, 1);
  assert.equal(leftovers([doc('<w:r><w:rPr><w:vanish/></w:rPr></w:r>'), entry('word/comments.xml', '<w:comments><w:comment w:id="0"/></w:comments>')]).length, 2);
});

test('bản xuất gỡ tên tác giả và vẫn đọc được', () => {
  const zip = writeZip(stripAuthors([
    doc('<w:p><w:r><w:t>Điều 1. Giá trị hợp đồng</w:t></w:r></w:p>'),
    entry('docProps/core.xml', '<cp:coreProperties><dc:creator>Người A</dc:creator><cp:lastModifiedBy>Người B</cp:lastModifiedBy></cp:coreProperties>'),
  ]));
  const core = readZip(zip).find((e) => e.name === 'docProps/core.xml').data.toString('utf8');
  assert.ok(!core.includes('Người A') && !core.includes('Người B'));
  assert.deepEqual(docxLines(zip), ['Điều 1. Giá trị hợp đồng']);
});
