// Tóm tắt 1 trang (10.4): sinh từ dữ liệu lúc trình duyệt, không viết tay.
const { changedRows, docxLines } = require('./compare');
const { changeFlags } = require('./rule-engine');
const ruleStore = require('./rule-store');
const repo = require('./repo');

const short = (s) => (s.length > 300 ? `${s.slice(0, 300)}…` : s);

// Bản gốc (tệp Word đầu tiên của người đề xuất) so với bản chốt, hoặc bản mới nhất.
async function mainChanges(c, kase, read) {
  const files = (await repo.filesOf(c, kase.id)).filter((f) => f.kind !== 'SIGNED' && f.scanStatus !== 'INFECTED' && !f.related && /\.docx$/i.test(f.name));
  const base = files.find((f) => f.kind === 'REQUESTER');
  const target = files.find((f) => f.id === kase.baselineFileId) || files.filter((f) => f.kind === 'REQUESTER').pop();
  if (!base || !target || base.sha256 === target.sha256) return null;
  try {
    const before = docxLines(await read(base.objectKey));
    const after = docxLines(await read(target.objectKey));
    if (!before || !after) return null;
    const rows = changedRows(before, after);
    return {
      before: base.name, after: target.name, total: rows.length,
      flags: changeFlags(await ruleStore.active(c), rows),
      rows: rows.slice(0, 8).map((r) => ({ before: short(r.before), after: short(r.after) })),
    };
  } catch (e) {
    console.error('Summary compare failed for case', kase.id, e.message);
    return null;
  }
}

async function buildSummary(c, kase, parts, override, read) {
  const decisions = (await c.query(
    `SELECT d.part, d.reason, u.full_name AS "byName", d.decided_at AS at FROM review_decisions d JOIN public_users u ON u.id = d.decided_by
     WHERE d.case_id = $1 AND d.valid ORDER BY d.id`, [kase.id],
  )).rows;
  // Chỉ lấy ghi chú đã chia sẻ: người đề xuất cũng đọc được tóm tắt.
  const notes = (await c.query(
    `SELECT body FROM review_messages WHERE case_id = $1 AND parent_id IS NULL AND status = 'NOTE' AND kind = 'CHAT' AND visibility = 'SHARED' ORDER BY id DESC LIMIT 5`,
    [kase.id],
  )).rows.map((r) => short(r.body));
  return {
    at: new Date().toISOString(), round: kase.round, amount: kase.amount, currency: kase.currency, supplierName: kase.supplierName,
    requesterName: kase.requesterName, changes: await mainChanges(c, kase, read), decisions, notes, override,
  };
}

module.exports = { buildSummary };
