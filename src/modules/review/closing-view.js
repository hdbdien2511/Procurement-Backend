// Dữ liệu khu "Chốt và trình duyệt" trên trang hồ sơ.
const closing = require('./closing');
const repo = require('./repo');
const { CONTRACT_DOCS, versionLabel } = require('./rules');

const SHOWN = ['CHO_CHOT', 'CHO_BO_SUNG', 'CHO_VENDOR', 'CHO_DUYET', 'DAT_YEU_CAU'];

async function closingView(c, user, kase, parts, files, openCount) {
  const exportsList = (await c.query(
    `SELECT e.id, e.name, e.round, e.created_at AS "createdAt", u.full_name AS "byName"
     FROM review_exports e JOIN public_users u ON u.id = e.exported_by WHERE e.case_id = $1 ORDER BY e.id DESC`, [kase.id],
  )).rows;
  if (!SHOWN.includes(kase.status) && !exportsList.length) return null;
  const lead = closing.leads(user, kase);
  const canBaseline = lead && closing.BASELINE_STATUSES.includes(kase.status);
  const baseline = files.find((f) => f.id === kase.baselineFileId);
  const contract = CONTRACT_DOCS.includes(kase.docType);
  return {
    needsBaseline: closing.needsBaseline(kase),
    baseline: baseline && {
      id: baseline.id, name: baseline.name, versionLabel: versionLabel(baseline),
      parts: parts.map((p) => {
        const mine = p.assigneeId === user.id && closing.BASELINE_STATUSES.includes(kase.status) && p.status === 'DAT';
        return { id: p.id, part: p.part, confirmed: p.baselineConfirmed, canConfirm: mine && !p.baselineConfirmed, canReopen: mine };
      }),
    },
    candidates: canBaseline
      ? files.filter((f) => closing.usable(f) && !f.related).map((f) => ({ id: f.id, label: `${f.versionLabel || versionLabel(f)} · ${f.name} (${f.uploadedByName})` })).reverse()
      : [],
    blockers: kase.status === 'CHO_CHOT' ? closing.blockers({ kase, parts, open: openCount, source: await repo.sourceOf(c, kase) }) : [],
    openCount,
    canSubmit: lead && kase.status === 'CHO_CHOT',
    canOverride: closing.isCoordinator(user, kase),
    canExport: canBaseline && contract && Boolean(baseline) && /\.docx$/i.test(baseline.name),
    canVendorAgree: lead && kase.status === 'CHO_VENDOR',
    canRecall: user.id === kase.requesterId && ['CHO_DUYET', 'DAT_YEU_CAU'].includes(kase.status) && parts.length > 0,
    exports: exportsList,
    summary: kase.summary,
  };
}

module.exports = { closingView };
