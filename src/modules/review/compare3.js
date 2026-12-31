// So 3 chiều (mục 9): bản gốc của người đề xuất, bản Tài chính, bản Pháp chế. Thuần logic, không đụng DB.
const { diff, pair } = require('./compare');
const { changeFlags, norm } = require('./rule-engine');

const NUMERIC = ['CHANGE_MONEY', 'CHANGE_PERCENT', 'CHANGE_TIME'].map((checkType) => ({ active: true, checkType, title: checkType }));
const numbersChanged = (before, after) => changeFlags(NUMERIC, [{ before, after }]).length > 0;

// Nhóm điều khoản theo mục 9.2; xét tiêu đề điều trước, rồi tới nội dung đoạn.
const TOPICS = [
  ['Phạt vi phạm', ['phạt', 'bồi thường']],
  ['Chấm dứt', ['chấm dứt', 'hủy hợp đồng', 'đình chỉ']],
  ['Giá trị và thanh toán', ['thanh toán', 'giá trị', 'đơn giá', 'tạm ứng', 'thuế', 'phí']],
  ['Tiến độ và nghiệm thu', ['tiến độ', 'nghiệm thu', 'bàn giao', 'thời hạn', 'giao hàng']],
];
const topicOf = (heading, text) => {
  for (const source of [heading, text]) {
    const value = norm(source || '');
    const found = value && TOPICS.find(([, keys]) => keys.some((k) => value.includes(norm(k))));
    if (found) return found[0];
  }
  return 'Khác';
};

// Một bản sửa so với bản gốc: đoạn gốc nào đổi thành gì ('' là xóa), đoạn mới chèn sau đoạn gốc nào (-1 là đầu văn bản).
function alignment(base, side) {
  const changed = new Map();
  const inserted = new Map();
  let at = 0;
  let dels = [];
  let inss = [];
  const addInsert = (anchor, text) => inserted.set(anchor, [...(inserted.get(anchor) || []), text]);
  const flush = () => {
    const start = dels.length ? dels[0] : at;
    // Ghép đoạn sửa với đoạn gốc giống nó trước, giữ thứ tự; phần còn lại ghép theo vị trí giữa hai mốc.
    const anchors = [];
    let next = 0;
    inss.forEach((text, j) => {
      for (let k = next; k < dels.length; k += 1) {
        if (pair(base[dels[k]], text)) { anchors.push([k, j]); next = k + 1; return; }
      }
    });
    let k = 0;
    let j = 0;
    for (const [mk, mj] of [...anchors, [dels.length, inss.length]]) {
      for (; k < mk && j < mj; k += 1, j += 1) changed.set(dels[k], inss[j]);
      for (; k < mk; k += 1) changed.set(dels[k], '');
      for (; j < mj; j += 1) addInsert(k > 0 ? dels[k - 1] : start - 1, inss[j]);
      if (mk < dels.length) changed.set(dels[mk], inss[mj]);
      k = mk + 1;
      j = mj + 1;
    }
    dels = [];
    inss = [];
  };
  for (const item of diff(base, side)) {
    if (item.type === 'del') { dels.push(at); at += 1; } else if (item.type === 'ins') inss.push(item.value);
    else { flush(); at += 1; }
  }
  flush();
  return { changed, inserted };
}

const EMPTY = { changed: new Map(), inserted: new Map() };

function entry(kind, op, clause, base, finance, legal) {
  const parts = (text) => (op === 'edit' && text ? pair(base, text) : null);
  return {
    kind, op, clause, topic: topicOf(clause, base || finance || legal),
    base, finance, legal, financeParts: parts(finance), legalParts: parts(legal),
    money: [finance, legal].some((text) => text !== null && numbersChanged(base, text)),
  };
}

// finance, legal: mảng đoạn của bản sửa, null nếu chưa có. Giá trị null trong kết quả là bên đó không đổi.
function group3(base, finance, legal) {
  const f = finance ? alignment(base, finance) : EMPTY;
  const l = legal ? alignment(base, legal) : EMPTY;
  const out = [];
  let clause = '';

  const inserts = (anchor) => {
    const left = [...(l.inserted.get(anchor) || [])];
    for (const text of f.inserted.get(anchor) || []) {
      let at = left.indexOf(text);
      if (at >= 0) out.push(entry('AGREED', 'ins', clause, '', text, left.splice(at, 1)[0]));
      else {
        // Hai đoạn mới gần giống nhau là cùng một ý được viết khác nhau.
        at = left.findIndex((other) => pair(text, other));
        if (at >= 0) out.push(entry('CONFLICT', 'ins', clause, '', text, left.splice(at, 1)[0]));
        else out.push(entry('FINANCE', 'ins', clause, '', text, null));
      }
    }
    for (const text of left) out.push(entry('LEGAL', 'ins', clause, '', null, text));
  };

  inserts(-1);
  base.forEach((line, i) => {
    if (/^(điều|article)\s+\d+/i.test(line.normalize('NFC'))) clause = line.slice(0, 160);
    const a = f.changed.has(i) ? f.changed.get(i) : null;
    const b = l.changed.has(i) ? l.changed.get(i) : null;
    if (a !== null || b !== null) {
      let kind = a === null ? 'LEGAL' : 'FINANCE';
      if (a !== null && b !== null) kind = a === b ? 'AGREED' : 'CONFLICT';
      out.push(entry(kind, a === '' || b === '' ? (a || b ? 'edit' : 'del') : 'edit', clause, line, a, b));
    }
    inserts(i);
  });
  return out;
}

const isDoc = (f) => /\.docx$/i.test(f.name) && !f.related;
const newest = (list) => [...list].sort((a, b) => b.round - a.round || b.id - a.id)[0] || null;
const commonPrefix = (a, b) => { let n = 0; while (n < a.length && a[n] === b[n]) n += 1; return n; };

// Tên văn bản chính mà tệp góp ý nói tới: trùng tên, không thì phần đầu tên giống nhất.
function documentOf(names, file) {
  const own = file.name.toLowerCase();
  return names.includes(own) ? own : [...names].sort((a, b) => commonPrefix(own, b) - commonPrefix(own, a))[0];
}

// Người tải tệp thuộc phần nào: người được phân công; phiếu chưa phân công thì người đủ quyền phần đó.
function partOfFile(file, parts, canReview) {
  const assigned = parts.find((p) => p.assigneeId === file.uploadedBy);
  if (assigned) return assigned.part;
  return ['FINANCE', 'LEGAL'].find((name) => parts.some((p) => p.part === name && !p.assigneeId && canReview(file.uploadedBy, p))) || null;
}

// Bản người đề xuất của một vòng, cùng văn bản chính.
function requesterOfRound(docs, name, round) {
  const own = docs.filter((f) => f.round === round);
  return newest(own.filter((f) => f.name.toLowerCase() === name)) || (own.length === 1 ? own[0] : null);
}

// Chọn bộ ba tệp. Bản gốc là bản người đề xuất của vòng mà các bản góp ý dựa vào (vòng 1 khi mới nộp).
function pickVersions(files, parts, canReview) {
  const docs = files.filter((f) => f.kind === 'REQUESTER' && isDoc(f));
  const rounds = [...new Set(docs.map((f) => f.round))].sort((a, b) => a - b);
  if (!docs.length) return { base: null, finance: null, legal: null, history: [] };
  const names = [...new Set([...docs].sort((a, b) => a.round - b.round || a.id - b.id).map((f) => f.name.toLowerCase()))];
  const reviews = files.filter((f) => f.kind === 'REVIEWER' && isDoc(f))
    .map((f) => ({ file: f, part: partOfFile(f, parts, canReview), doc: documentOf(names, f) }))
    .filter((r) => r.part);
  // Hai bên phải cùng một văn bản: lấy văn bản có nhiều bên góp ý nhất, rồi tới văn bản nộp trước.
  const sides = (name) => new Set(reviews.filter((r) => r.doc === name).map((r) => r.part)).size;
  const name = [...names].sort((a, b) => sides(b) - sides(a))[0];
  const latest = (part) => newest(reviews.filter((r) => r.doc === name && r.part === part).map((r) => r.file));
  const finance = latest('FINANCE');
  const legal = latest('LEGAL');
  const history = rounds.map((r) => requesterOfRound(docs, name, r)).filter(Boolean);
  const used = [finance, legal].filter(Boolean).map((f) => f.round);
  const basedOn = used.length ? Math.min(...used) : history[0]?.round;
  const base = [...history].reverse().find((f) => f.round <= basedOn) || history[0] || null;
  return { base, finance, legal, history, mixedRounds: new Set(used).size > 1 };
}

module.exports = { group3, numbersChanged, pickVersions, topicOf };
