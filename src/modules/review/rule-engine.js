// Áp quy tắc rà soát lên nội dung tài liệu. Thuần logic. Từ khóa so nguyên văn, không nhận biểu thức.
const VALUES = {
  CHANGE_MONEY: /\d{1,3}(?:[.,]\d{3})+(?!\s*%)|\d+(?:[.,]\d+)?\s*(?:triệu|tỷ|đồng|VND|VNĐ|USD|HKD)/giu,
  CHANGE_PERCENT: /\d+(?:[.,]\d+)?\s*%/g,
  CHANGE_TIME: /\d{1,2}\/\d{1,2}\/\d{4}|\d+(?:\s*\([^)]*\))?\s*(?:ngày|tuần|tháng|năm|giờ)/giu,
};

const norm = (s) => String(s).normalize('NFC').toLowerCase();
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

function check(rule, lines) {
  if (rule.checkType === 'MANUAL' || !lines.length) return { status: 'MANUAL' };
  const matched = lines.filter((line) => hits(line, keywordsOf(rule)));
  if (rule.checkType === 'REQUIRE') return matched.length ? { status: 'OK', evidence: matched[0] } : { status: 'FLAG' };
  const bad = rule.checkType === 'FORBID' ? matched[0]
    : matched.find((line) => [...line.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].some((m) => Number(m[1].replace(',', '.')) > Number(rule.threshold)));
  return bad ? { status: 'FLAG', evidence: bad } : { status: 'OK' };
}

// Quy tắc áp cho loại hồ sơ này; quy tắc "khi đổi" kiểm ở phần so sánh.
function checkDocument(rules, docType, lines) {
  return rules
    .filter((r) => r.active && !r.checkType.startsWith('CHANGE_') && (!r.docTypes.length || r.docTypes.includes(docType)))
    .map((r) => {
      const { status, evidence } = check(r, lines);
      return { code: r.code, area: r.area, title: r.title, benefit: r.benefit, level: r.level, status, evidence: evidence?.slice(0, 300) };
    });
}

module.exports = { changeFlags, checkDocument };
