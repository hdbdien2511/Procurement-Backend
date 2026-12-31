// Thay đổi giữa hai bản Word mới nhất của hồ sơ, theo đúng quyền xem tệp.
const { getObject } = require('../../shared/storage');
const { changedRows, docxLines, latestPair } = require('./compare');
const { changeFlags } = require('./rule-engine');
const ruleStore = require('./rule-store');
const queries = require('./queries');

const CACHE_MAX = 200;
const ROWS_MAX = 100;
const cache = new Map();

async function compareFiles(base, target) {
  const key = `${base.sha256}:${target.sha256}`;
  if (!cache.has(key)) {
    const [a, b] = await Promise.all([getObject(base.objectKey), getObject(target.objectKey)]);
    const before = docxLines(a);
    const after = docxLines(b);
    if (!before || !after) return null;
    const rows = changedRows(before, after);
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, rows);
  }
  return cache.get(key);
}

const label = (f) => `v${f.round}.${f.seq} · ${f.name}`;

// null: hồ sơ chưa có hai bản Word để so, người này không được xem, hoặc tệp không đọc được.
async function changesOf(user, caseId) {
  try {
    const found = latestPair(await queries.visibleFiles(user, caseId));
    if (!found) return null;
    const result = await compareFiles(found.base, found.target);
    // Cảnh báo tính lại mỗi lần gọi để sửa quy tắc có hiệu lực ngay.
    return result && {
      caseId, before: label(found.base), after: label(found.target), total: result.length,
      flags: changeFlags(await ruleStore.active(), result),
      rows: result.slice(0, ROWS_MAX).map(({ before, after, ...r }) => r),
    };
  } catch (e) {
    console.error('Compare failed for case', caseId, e.message);
    return null;
  }
}

// Danh sách chỉ cần số đoạn và cảnh báo, không gửi nội dung.
async function summaries(user, ids) {
  const out = [];
  for (const id of ids) {
    const r = await changesOf(user, id);
    if (r) out.push({ caseId: id, before: r.before, after: r.after, total: r.total, flags: r.flags });
  }
  return out;
}

module.exports = { changesOf, summaries };
