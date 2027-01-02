// Phần máy chủ giữ trong ô sheet của một dòng forecast: dòng chi tiết, bình luận, cờ cần sửa, mốc lần trình. Không phụ thuộc DB.

// Cột Khối chỉ xem ở bước lập và duyệt phát hành; các khóa còn lại do máy chủ ghi, client không gửi đè được.
const LOCKED = ['khoiAmount', 'khoiFactors', 'khoiComment'];
const SERVER = [...LOCKED, 'threads', 'fix', 'submitted', 'previous'];
const FIELDS = ['fad', 'khoi'];

const round = (n) => Math.round(Number(n) || 0);
const has = (v) => v !== null && v !== undefined && v !== '';

// Thành tiền của một dòng chi tiết: có số lượng và đơn giá thì nhân, không thì lấy số trọn gói.
const itemAmount = (x) => (has(x.quantity) && has(x.price) ? round(x.quantity * x.price) : round(x.amount));
const itemsOf = (items) => (items || []).map((x) => ({ ...x, amount: itemAmount(x) }));
const itemsTotal = (items) => itemsOf(items).reduce((s, x) => s + x.amount, 0);

// sheet gửi lên ghép với sheet đang lưu: phần máy chủ giữ nguyên bản cũ.
function mergeSheet(before, sent) {
  const next = { ...(sent || {}) };
  for (const key of SERVER) {
    if (before && key in before) next[key] = before[key];
    else delete next[key];
  }
  if (next.items) {
    next.items = itemsOf(next.items);
    if (!next.items.length) delete next.items;
  }
  return next;
}

// Đã tách dòng chi tiết thì số của mã bằng tổng các dòng.
const overrideOf = (sheet, override) => (sheet.items?.length ? itemsTotal(sheet.items) : override);

const threadsOf = (sheet) => Object.fromEntries(FIELDS.map((f) => [f, sheet?.threads?.[f] || []]));

function addComment(sheet, field, comment) {
  const threads = threadsOf(sheet);
  return { ...sheet, threads: { ...threads, [field]: [...threads[field], comment] } };
}

// Chỉ xóa được bình luận của mình. Không thấy hoặc không phải của mình thì trả null.
function removeComment(sheet, field, id, userId) {
  const threads = threadsOf(sheet);
  const found = threads[field].find((x) => x.id === id);
  if (!found || found.byId !== userId) return null;
  return { ...sheet, threads: { ...threads, [field]: threads[field].filter((x) => x !== found) } };
}

// Số của lần trình này; lần trước đó được giữ để người duyệt thấy ô đã đổi.
function markSubmitted(sheet, line) {
  const now = { amount: line.amount, note: line.note || '' };
  return { ...sheet, previous: sheet?.submitted || null, submitted: now };
}

/*
 * Ô đã đổi kèm số cũ, để người duyệt rà. So với lần trình gần nhất (số sửa sau khi trình);
 * chưa sửa gì sau khi trình thì so với lần trình trước đó. Chưa trình lần nào thì chưa có gì để so.
 */
function wasOf(sheet, line) {
  const out = {};
  for (const key of ['amount', 'note']) {
    const now = key === 'note' ? line.note || '' : line.amount;
    const base = [sheet?.submitted, sheet?.previous].find((x) => x && x[key] !== now);
    if (base) out[key] = base[key];
  }
  return out;
}
const changedSince = (sheet, line) => Object.keys(wasOf(sheet, line));

const unfixed = (lines) => lines.filter((l) => !l.excluded && l.sheet?.fix && !l.sheet.fix.done).map((l) => l.costCode);

module.exports = { LOCKED, addComment, changedSince, itemAmount, itemsTotal, markSubmitted, mergeSheet, overrideOf, removeComment, threadsOf, unfixed, wasOf };
