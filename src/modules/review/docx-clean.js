// Kiểm và làm sạch tệp Word trước khi gửi nhà cung cấp (mục 10.2). Thuần logic.
const { deflateRawSync, inflateRawSync } = require('zlib');

const MAX_ENTRY = 50 * 1024 * 1024;

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buffer) => {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function readZip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) return null;
  const entries = [];
  let p = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i += 1) {
    const nameLength = buffer.readUInt16LE(p + 28);
    const local = buffer.readUInt32LE(p + 42);
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLength);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + buffer.readUInt32LE(p + 20));
    entries.push({ name, data: buffer.readUInt16LE(p + 10) ? inflateRawSync(raw, { maxOutputLength: MAX_ENTRY }) : raw });
    p += 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
  }
  return entries;
}

function writeZip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const n = Buffer.from(name);
    const packed = deflateRawSync(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    locals.push(head, n, packed);
    central.push(entry, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

// Những thứ nội bộ còn sót trong tệp, phải xử lý trong Word trước khi gửi.
function leftovers(entries) {
  const xml = entries.filter((e) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(e.name)).map((e) => e.data.toString('utf8')).join('');
  const comments = entries.find((e) => e.name === 'word/comments.xml')?.data.toString('utf8') || '';
  const found = [];
  if (/<w:comment[\s>]/.test(comments)) found.push('còn chú thích (comment)');
  if (/<w:(ins|del|moveFrom|moveTo|rPrChange|pPrChange|tblPrChange|trPrChange|tcPrChange|sectPrChange)[\s>/]/.test(xml)) found.push('còn thay đổi theo dõi (Track Changes) chưa chấp nhận hoặc từ chối');
  if (/<w:(vanish|webHidden)(\s*\/>|\s+w:val="(1|true|on)")/.test(xml)) found.push('còn chữ ẩn');
  return found;
}

const BLANK = /<(dc:creator|cp:lastModifiedBy|Company|Manager)>[^<]*<\/\1>/g;

// Gỡ thông tin tác giả.
const stripAuthors = (entries) => entries.map((e) => (/^docProps\/(core|app)\.xml$/.test(e.name)
  ? { name: e.name, data: Buffer.from(e.data.toString('utf8').replace(BLANK, '<$1></$1>')) }
  : e));

module.exports = { leftovers, readZip, stripAuthors, writeZip };
