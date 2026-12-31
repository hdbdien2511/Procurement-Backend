// Áp quy tắc rà soát lên nội dung tài liệu. Thuần logic. Từ khóa so nguyên văn, không nhận biểu thức.
const VALUES = {
  CHANGE_MONEY: /\d{1,3}(?:[.,]\d{3})+(?!\s*%)|\d+(?:[.,]\d+)?\s*(?:triệu|tỷ|đồng|VND|VNĐ|USD|HKD)/giu,
  CHANGE_PERCENT: /\d+(?:[.,]\d+)?\s*%/g,
  CHANGE_TIME: /\d{1,2}\/\d{1,2}\/\d{4}|\d+(?:\s*\([^)]*\))?\s*(?:ngày|tuần|tháng|năm|giờ)/giu,
};

// Hai kiểu đặt dấu (oà/òa, uý/úy) coi như một.
const TONES = { oà: 'òa', oá: 'óa', oả: 'ỏa', oã: 'õa', oạ: 'ọa', oè: 'òe', oé: 'óe', oẻ: 'ỏe', oẽ: 'õe', oẹ: 'ọe', uỳ: 'ùy', uý: 'úy', uỷ: 'ủy', uỹ: 'ũy', uỵ: 'ụy' };
// Bỏ ký tự ẩn và gộp khoảng trắng để không né được từ khóa.
const norm = (s) => String(s).normalize('NFC').toLowerCase()
  .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '').replace(/\s+/g, ' ')
  .replace(/oà|oá|oả|oã|oạ|oè|oé|oẻ|oẽ|oẹ|uỳ|uý|uỷ|uỹ|uỵ/g, (m) => TONES[m]);
// Từ phủ định đứng sát trước từ khóa, chỉ cách bởi vài từ đệm.
const NEGATED = /(?:^|[\s,;:(])(?:không|chưa|chẳng|được miễn|miễn trừ|loại trừ)(?: (?:được|có|phải|áp dụng|chịu|cần|bị|quyền|nghĩa vụ|điều khoản|việc|bất kỳ|mọi))* ?$/;
const keywordsOf = (rule) => norm(rule.keywords || '').split(',').map((k) => k.trim()).filter(Boolean);
const hits = (text, keys) => keys.some((k) => norm(text).includes(k));
const found = (text, re) => (norm(text).match(re) || []).map((s) => s.replace(/\s+/g, '')).sort().join('|');

// Tên các quy tắc "khi đổi" bị chạm bởi những đoạn thay đổi.
function changeFlags(rules, rows) {
  return rules.filter((rule) => {
    if (!rule.active) return false;
    if (VALUES[rule.checkType]) return rows.some((r) => found(r.before, VALUES[rule.checkType]) !== found(r.after, VALUES[rule.checkType]));
    if (rule.checkType !== 'CHANGE_TEXT') return false;
    const keys = keywordsOf(rule);
    return rows.some((r) => hits(r.before, keys) || hits(r.after, keys));
  }).map((rule) => rule.title);
}

// Câu có từ khóa và từ khóa không bị phủ định.
function states(line, keys) {
  const text = norm(line);
  return keys.some((k) => {
    for (let i = text.indexOf(k); i >= 0; i = text.indexOf(k, i + 1)) if (!NEGATED.test(text.slice(0, i))) return true;
    return false;
  });
}

// Tỷ lệ % của mệnh đề chứa từ khóa; mệnh đề đó không ghi số thì xét mệnh đề kế tiếp.
function overLimit(line, keys, max) {
  const clauses = norm(line).split(/[;,.] | và /);
  const rates = (s = '') => [...s.matchAll(/(\d+(?:[.,]\d+)?) ?(?:%|phần trăm)/g)].map((m) => Number(m[1].replace(',', '.')));
  return clauses.some((clause, i) => {
    if (!keys.some((k) => clause.includes(k))) return false;
    const own = rates(clause);
    return (own.length ? own : rates(clauses[i + 1])).some((n) => n > max);
  });
}

// Đoạn kết thúc bằng dấu hai chấm được đọc cùng đoạn sau.
const joinColon = (lines) => lines.map((line, i) => (/:\s*$/.test(line) && lines[i + 1] ? `${line} ${lines[i + 1]}` : line));

function check(rule, lines) {
  if (rule.checkType === 'MANUAL' || !lines.length) return { status: 'MANUAL' };
  const keys = keywordsOf(rule);
  if (rule.checkType === 'MAX_PERCENT') {
    const bad = joinColon(lines).find((line) => overLimit(line, keys, Number(rule.threshold)));
    return bad ? { status: 'FLAG', evidence: bad } : { status: 'OK' };
  }
  const stated = lines.find((line) => states(line, keys));
  if (rule.checkType === 'FORBID') return stated ? { status: 'FLAG', evidence: stated } : { status: 'OK' };
  // REQUIRE: chỉ có câu phủ định thì vẫn báo, kèm câu đó.
  return stated ? { status: 'OK', evidence: stated } : { status: 'FLAG', evidence: lines.find((line) => hits(line, keys)) };
}

// Quy tắc áp cho loại hồ sơ này; quy tắc "khi đổi" kiểm ở phần so sánh.
// Chưa rõ loại hợp đồng hoặc loại "Khác" thì áp hết, thà báo thừa hơn bỏ sót.
const appliesKind = (rule, kind) => !rule.contractKinds?.length || !kind || kind === 'KHAC' || rule.contractKinds.includes(kind);

function checkDocument(rules, docType, lines, kind = null) {
  return rules
    .filter((r) => r.active && !r.checkType.startsWith('CHANGE_') && (!r.docTypes.length || r.docTypes.includes(docType)) && appliesKind(r, kind))
    .map((r) => {
      const { status, evidence } = check(r, lines);
      return { code: r.code, area: r.area, title: r.title, benefit: r.benefit, level: r.level, status, evidence: evidence?.slice(0, 300) };
    });
}

module.exports = { changeFlags, checkDocument, norm };
