// Màn đối chiếu 3 chiều và ra quyết định (mục 9).
const { requirePermission, userAccess } = require('../identity/index');
const { pool } = require('../../shared/db');
const { getObject } = require('../../shared/storage');
const { changedRows, docxLines } = require('./compare');
const { group3, numbersChanged, pickVersions } = require('./compare3');
const { ANY, idOf, wrap } = require('./http');
const queries = require('./queries');
const repo = require('./repo');
const { changeFlags } = require('./rule-engine');
const ruleStore = require('./rule-store');
const { eligible, versionLabel } = require('./rules');

const ROWS_MAX = 200;

const describe = (f) => f && { id: f.id, round: f.round, label: `${versionLabel(f)} · ${f.name}`, byName: f.uploadedByName };

async function linesOf(file) {
  try {
    return docxLines(await getObject(file.objectKey));
  } catch (e) {
    console.error('Cannot read review file', file.id, e.message);
    return null;
  }
}

// Người đề xuất chỉ thấy chuỗi đã chia sẻ. Chuỗi có nhắc tên lên trước.
async function openThreads(caseId, sharedOnly) {
  return (await pool.query(
    `SELECT m.id, u.full_name AS "authorName", m.body, m.visibility, m.created_at AS "createdAt",
            (SELECT array_agg(v.full_name) FROM public_users v WHERE v.id = ANY(m.mentions)) AS "mentionNames",
            (SELECT count(*)::int FROM review_messages r WHERE r.parent_id = m.id) AS replies
     FROM review_messages m LEFT JOIN public_users u ON u.id = m.author_id
     WHERE m.case_id = $1 AND m.status = 'OPEN' AND m.parent_id IS NULL AND ($2::boolean = false OR m.visibility = 'SHARED')
     ORDER BY (cardinality(m.mentions) > 0) DESC, m.id`,
    [caseId, sharedOnly],
  )).rows;
}

async function compare3(user, caseId) {
  // visibleFiles kiểm quyền trên hồ sơ và bỏ tệp người này không được xem.
  const files = await queries.visibleFiles(user, caseId);
  const kase = await repo.getCase(pool, caseId);
  const parts = await repo.partsOf(pool, [caseId]);
  const uploaders = new Map();
  for (const id of new Set(files.filter((f) => f.kind === 'REVIEWER' && f.uploadedBy).map((f) => f.uploadedBy))) {
    uploaders.set(id, await userAccess(pool, id));
  }
  const canReview = (id, part) => {
    const u = uploaders.get(id);
    return Boolean(u) && u.id !== kase.requesterId && eligible(u, part.part, kase.docType, part.roleCode);
  };
  const picked = pickVersions(files, parts, canReview);
  const rules = await ruleStore.active();

  const cache = new Map();
  const read = (f) => {
    if (!cache.has(f.id)) cache.set(f.id, linesOf(f));
    return cache.get(f.id);
  };

  const base = picked.base && await read(picked.base);
  const finance = picked.finance && await read(picked.finance);
  const legal = picked.legal && await read(picked.legal);
  let reason = null;
  if (!picked.base) reason = 'Hồ sơ chưa có văn bản Word (.docx) của người đề xuất để đối chiếu.';
  else if (!base || (picked.finance && !finance) || (picked.legal && !legal)) reason = 'Có tệp Word không đọc được, mở tệp để kiểm tra.';
  else if (!finance && !legal) reason = 'Chưa có bản góp ý Word của Tài chính hay Pháp chế.';
  else if (!finance || !legal) reason = 'Mới có bản góp ý của một bên, chỉ so hai chiều với bản gốc.';

  const items = base && (finance || legal) ? group3(base, finance || null, legal || null) : [];
  const count = (kind) => items.filter((i) => i.kind === kind).length;
  const sideRows = [finance, legal].filter(Boolean).flatMap((side) => (base ? changedRows(base, side) : []));

  const rounds = [];
  for (let i = 1; i < picked.history.length; i += 1) {
    const [from, to] = [picked.history[i - 1], picked.history[i]];
    const [a, b] = [await read(from), await read(to)];
    if (!a || !b) continue;
    const rows = changedRows(a, b);
    rounds.push({
      from: describe(from), to: describe(to), total: rows.length, flags: changeFlags(rules, rows),
      rows: rows.slice(0, ROWS_MAX).map((r) => ({ ...r, money: numbersChanged(r.before, r.after) })),
    });
  }

  return {
    caseId, code: kase.code, title: kase.title, reason,
    mixedRounds: Boolean(picked.mixedRounds),
    base: describe(picked.base), finance: describe(picked.finance), legal: describe(picked.legal),
    total: items.length,
    counts: { CONFLICT: count('CONFLICT'), AGREED: count('AGREED'), FINANCE: count('FINANCE'), LEGAL: count('LEGAL'), MONEY: items.filter((i) => i.money).length },
    flags: changeFlags(rules, sideRows),
    // Xung đột và đoạn đổi số không bị cắt khi văn bản quá dài.
    items: items.length <= ROWS_MAX ? items : items.filter((i, n) => i.kind === 'CONFLICT' || i.money || n < ROWS_MAX),
    threads: await openThreads(caseId, kase.requesterId === user.id),
    rounds,
  };
}

function registerCompareRoutes(router) {
  // Xem nội dung thay đổi được ghi nhật ký (QT03-BR-12).
  router.get('/cases/:id/compare3', requirePermission(...ANY), wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const result = await compare3(req.user, id);
    await repo.log(pool, req.user.id, 'VIEW_CHANGES', id);
    res.json(result);
  }));
}

module.exports = { registerCompareRoutes };
