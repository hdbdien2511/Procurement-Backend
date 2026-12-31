const test = require('node:test');
const assert = require('node:assert');
const { deflateRawSync } = require('zlib');
const { changedRows, docxLines, latestPair, ruleFlags } = require('../src/modules/review/compare');

// Gói zip tối thiểu chỉ có word/document.xml.
function docx(paragraphs) {
  const name = Buffer.from('word/document.xml');
  const xml = paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('');
  const data = deflateRawSync(Buffer.from(xml));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

test('đọc đoạn văn từ tệp docx', () => {
  assert.deepStrictEqual(docxLines(docx(['Điều 1', 'A &amp; B'])), ['Điều 1', 'A & B']);
  assert.strictEqual(docxLines(Buffer.from('không phải zip, chỉ là chữ thường')), null);
});

test('đoạn sửa, thêm, xóa và cảnh báo theo quy tắc', () => {
  const before = ['Điều 1. Phạm vi', 'Bên A thanh toán 100.000.000 đồng trong 30 ngày', 'Phạt 8% giá trị'];
  const after = ['Điều 1. Phạm vi', 'Bên A thanh toán 100.000.000 đồng trong 45 ngày', 'Phạt 8% giá trị', 'Bảo hành 12 tháng'];
  const rows = changedRows(before, after);
  assert.deepStrictEqual(rows.map((r) => r.type), ['edit', 'ins']);
  assert.deepStrictEqual(ruleFlags(rows), ['Thời hạn, ngày tháng', 'Điều khoản thanh toán']);
  assert.deepStrictEqual(ruleFlags(changedRows(['Phạt 8%'], ['Phạt 12%'])), ['Tỷ lệ %', 'Phạt, bồi thường']);
  assert.deepStrictEqual(ruleFlags(changedRows(['Giá 1.000.000 đồng'], ['Giá 2.000.000 đồng'])), ['Số tiền']);
  assert.deepStrictEqual(changedRows(before, before), []);
});

test('chọn cặp mới nhất, không so bản gốc đầu tiên', () => {
  const file = (id, round, kind, name = 'hd.docx') => ({ id, round, kind, name });
  assert.strictEqual(latestPair([file(1, 1, 'REQUESTER')]), null);
  const pair = latestPair([file(1, 1, 'REQUESTER'), file(2, 2, 'REQUESTER'), file(3, 2, 'REQUESTER', 'phu-luc.pdf')]);
  assert.deepStrictEqual([pair.base.id, pair.target.id], [1, 2]);
});
