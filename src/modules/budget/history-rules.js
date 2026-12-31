// Giá trị cũ, giá trị mới của từng dòng ngân sách (mục 7.3). Không phụ thuộc DB.
const { inScope } = require('./scope');

const keyOf = (l) => JSON.stringify([l.costCode, l.costCenter || '', l.projectCode || '', l.expenseType || '']);
const note = (l) => l?.justification?.trim() || '';

function diffLines(before, after) {
  const old = new Map(before.map((l) => [keyOf(l), l]));
  const now = new Map(after.map((l) => [keyOf(l), l]));
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((key) => {
    const a = old.get(key);
    const b = now.get(key);
    if (a && b && a.amount === b.amount && note(a) === note(b)) return [];
    const line = b || a;
    return [{
      costCode: line.costCode, costName: line.costName || null, budgetLevel: line.budgetLevel || null,
      expenseType: line.expenseType || null,
      oldAmount: a ? a.amount : null, newAmount: b ? b.amount : null,
      oldNote: note(a), newNote: note(b),
    }];
  });
}

// entries: nhật ký theo thứ tự mới nhất trước. restriction: null khi xem được cả phiếu.
function lineHistory(entries, restriction) {
  return entries.flatMap((e) => {
    const changes = diffLines(e.before?.lines || [], e.after?.lines || [])
      .filter((c) => !restriction || inScope(restriction, c));
    return changes.length ? [{ action: e.action, createdAt: e.createdAt, actorId: e.actorId, note: e.after?.note || null, changes }] : [];
  });
}

module.exports = { diffLines, lineHistory };
