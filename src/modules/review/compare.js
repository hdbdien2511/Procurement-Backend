// So hai bản Word và cảnh báo theo quy tắc. Thuần logic, không đụng DB.
const { inflateRawSync } = require('zlib');

const MAX_XML = 20 * 1024 * 1024;
const MAX_CELLS = 16e6;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const unescapeXml = (s) => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, e) => {
  if (e[0] !== '#') return ENTITIES[e] ?? all;
  return String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
});

// Đọc một tệp trong gói zip; giới hạn dung lượng giải nén để chặn tệp nén bom.
function unzipEntry(buffer, wanted) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) return null;
  let p = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i += 1) {
    const nameLength = buffer.readUInt16LE(p + 28);
    const local = buffer.readUInt32LE(p + 42);
    if (buffer.toString('utf8', p + 46, p + 46 + nameLength) === wanted) {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + buffer.readUInt32LE(p + 20));
      return (buffer.readUInt16LE(p + 10) ? inflateRawSync(data, { maxOutputLength: MAX_XML }) : data).toString('utf8');
    }
    p += 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
  }
  return null;
}

// Mỗi đoạn văn một dòng; mỗi hàng bảng một dòng. Cùng cách đọc với apps/user/src/readers.js.
function docxLines(buffer) {
  const xml = unzipEntry(buffer, 'word/document.xml');
  if (!xml) return null;
  const lines = [];
  const tables = [];
  let text = '';
  let inText = false;
  let skip = 0;
  for (const [, tag, plain] of xml.matchAll(/<([^>]+)>|([^<]+)/g)) {
    if (plain !== undefined) {
      if (inText && !skip) text += unescapeXml(plain);
      continue;
    }
    const closing = tag[0] === '/';
    const self = tag.endsWith('/');
    const name = tag.replace(/^\//, '').split(/[\s/]/)[0];
    if ((name === 'w:moveFrom' || name === 'mc:Fallback') && !self) skip += closing ? -1 : 1;
    else if (name === 'w:t') inText = !closing && !self;
    else if (name === 'w:tab' && self) text += '\t';
    else if (name === 'w:br' && self) text += '\n';
    else if (name === 'w:tbl' && !closing) tables.push([]);
    else if (name === 'w:tr' && !closing && tables.length) tables.at(-1).push([]);
    else if (name === 'w:tc' && !closing && tables.length) tables.at(-1).at(-1)?.push('');
    else if (name === 'w:p' && (closing || self)) {
      const row = tables.at(-1)?.at(-1);
      if (row?.length) row[row.length - 1] += `${row.at(-1) ? '\n' : ''}${text}`;
      else lines.push(text);
      text = '';
    } else if (name === 'w:tbl' && closing) {
      const rows = tables.pop().map((r) => r.join(' | '));
      const outer = tables.at(-1)?.at(-1);
      if (outer?.length) outer[outer.length - 1] += rows.join('\n');
      else lines.push(...rows);
    }
  }
  return lines.map((s) => s.trim()).filter(Boolean);
}

// Dãy con chung dài nhất.
function diff(a, b) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out = a.slice(0, head).map((value) => ({ type: 'same', value }));
  if ((x.length + 1) * (y.length + 1) > MAX_CELLS) {
    out.push(...x.map((value) => ({ type: 'del', value })), ...y.map((value) => ({ type: 'ins', value })));
  } else {
    const width = y.length + 1;
    const table = new Int32Array((x.length + 1) * width);
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ type: 'same', value: x[i] }); i += 1; j += 1; }
      else if (i < x.length && (j >= y.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) { out.push({ type: 'del', value: x[i] }); i += 1; }
      else { out.push({ type: 'ins', value: y[j] }); j += 1; }
    }
  }
  return [...out, ...a.slice(a.length - tail).map((value) => ({ type: 'same', value }))];
}

const words = (s) => s.split(/(\s+)/).filter(Boolean);

// Hai đoạn còn chung từ khoảng 30% thì coi là một đoạn được sửa.
function pair(before, after) {
  const parts = diff(words(before), words(after));
  const kept = parts.filter((p) => p.type === 'same').reduce((n, p) => n + p.value.trim().length, 0);
  return kept * 10 >= Math.max(before.length, after.length) * 3 ? parts : null;
}

// Chỉ trả các đoạn thay đổi: {type: 'del' | 'ins' | 'edit', before, after, text | parts}.
function changedRows(before, after) {
  const out = [];
  const dels = [];
  const inss = [];
  const flush = () => {
    for (let k = 0; k < Math.max(dels.length, inss.length); k += 1) {
      const parts = k < dels.length && k < inss.length ? pair(dels[k], inss[k]) : null;
      if (parts) out.push({ type: 'edit', before: dels[k], after: inss[k], parts });
      else {
        if (k < dels.length) out.push({ type: 'del', before: dels[k], after: '', text: dels[k] });
        if (k < inss.length) out.push({ type: 'ins', before: '', after: inss[k], text: inss[k] });
      }
    }
    dels.length = 0;
    inss.length = 0;
  };
  for (const item of diff(before, after)) {
    if (item.type === 'del') dels.push(item.value);
    else if (item.type === 'ins') inss.push(item.value);
    else flush();
  }
  flush();
  return out;
}

// Quy tắc cảnh báo. [ASSUMPTION] danh sách tạm, FAD và Pháp chế chưa xác nhận.
const VALUES = [
  ['Số tiền', /\d{1,3}(?:[.,]\d{3})+(?!\s*%)|\d+(?:[.,]\d+)?\s*(?:triệu|tỷ|đồng|VND|VNĐ|USD|HKD)/giu],
  ['Tỷ lệ %', /\d+(?:[.,]\d+)?\s*%/g],
  ['Thời hạn, ngày tháng', /\d{1,2}\/\d{1,2}\/\d{4}|\d+(?:\s*\([^)]*\))?\s*(?:ngày|tuần|tháng|năm|giờ)/giu],
];
const TOPICS = [
  ['Điều khoản thanh toán', /thanh toán|tạm ứng/iu],
  ['Phạt, bồi thường', /phạt|bồi thường/iu],
  ['Chấm dứt hợp đồng', /chấm dứt|đơn phương/iu],
];
const found = (text, re) => (text.match(re) || []).map((s) => s.replace(/\s+/g, '').toLowerCase()).sort().join('|');

function ruleFlags(rows) {
  const value = VALUES.filter(([, re]) => rows.some((r) => found(r.before, re) !== found(r.after, re))).map(([name]) => name);
  const topic = TOPICS.filter(([, re]) => rows.some((r) => re.test(r.before) || re.test(r.after))).map(([name]) => name);
  return [...value, ...topic];
}

// Bản được so: bản người đề xuất cùng tên gần nhất trước đó, không có thì tệp Word tên giống nhất.
function baseOf(files, file) {
  const name = file.name.toLowerCase();
  const earlier = (f) => (file.kind === 'REVIEWER' ? f.round <= file.round : f.round < file.round || (f.round === file.round && f.id < file.id));
  const others = files.filter((f) => f.id < file.id && /\.docx$/i.test(f.name));
  const same = others.filter((f) => f.kind === 'REQUESTER' && f.name.toLowerCase() === name && earlier(f))
    .sort((a, b) => b.round - a.round || b.id - a.id)[0];
  if (same) return same;
  const prefix = (other) => { let n = 0; while (n < name.length && other[n] === name[n]) n += 1; return n; };
  const score = (f) => (f.kind === 'REQUESTER' ? 100000 : 0) + prefix(f.name.toLowerCase());
  return others.sort((a, b) => score(b) - score(a) || a.id - b.id)[0] || null;
}

// Cặp mới nhất của hồ sơ.
function latestPair(files) {
  for (const target of [...files].sort((a, b) => b.id - a.id)) {
    if (!/\.docx$/i.test(target.name) || target.kind === 'SIGNED') continue;
    const base = baseOf(files, target);
    if (base) return { base, target };
  }
  return null;
}

module.exports = { changedRows, docxLines, latestPair, ruleFlags };
