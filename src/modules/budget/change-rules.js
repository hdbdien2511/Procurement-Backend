// Quy tắc của lịch sử thay đổi số. Không phụ thuộc DB.

const lineKey = (x) => JSON.stringify([x.costCode, x.expenseType || 'BAU', x.item || '']);
const fieldKey = (x) => JSON.stringify([lineKey(x), x.field || 'amount']);

// Trống là null; số làm tròn 2 số lẻ như cột tiền.
function clean(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  if (typeof v === 'string') return v.trim() || null;
  return v;
}
const same = (a, b) => JSON.stringify(clean(a)) === JSON.stringify(clean(b));
const isNumber = (c) => typeof c.oldValue === 'number' || typeof c.newValue === 'number';

/*
 * changes: [{costCode, expenseType, item, field, oldValue, newValue, reason, enteredBy}].
 * last: Map fieldKey -> {actorId, value} là lần ghi gần nhất. Số đã đổi mà không qua lịch sử thì tin enteredBy.
 * Sửa hoặc bỏ một số do người khác nhập bắt buộc có lý do. Không biết ai nhập (số máy tính) thì không đòi.
 */
function prepareChanges(changes, { last = new Map(), userId, reason, enforce = true }) {
  const rows = [];
  const missing = [];
  for (const c of changes) {
    const oldValue = clean(c.oldValue);
    const newValue = clean(c.newValue);
    if (same(oldValue, newValue)) continue;
    const row = {
      costCode: c.costCode, expenseType: c.expenseType || 'BAU', item: c.item || '', field: c.field || 'amount',
      oldValue, newValue, reason: clean(c.reason) || clean(reason),
    };
    const known = last.get(fieldKey(row));
    const author = known && same(known.value, oldValue) ? known.actorId : c.enteredBy ?? null;
    if (enforce && isNumber(row) && oldValue !== null && author !== null && author !== userId && !row.reason) missing.push(row);
    rows.push(row);
  }
  return { rows, missing };
}

const note = (l) => l.justification?.trim() || '';

// Gộp dòng phiếu theo mã, BAU/NEW, dự án: đổi Cost Center không tính là đổi số.
function totals(lines) {
  const map = new Map();
  for (const l of lines) {
    const key = { costCode: l.costCode, expenseType: l.expenseType || 'BAU', item: l.projectCode || '' };
    const at = map.get(lineKey(key)) || { ...key, amount: 0, money: {}, notes: [] };
    at.amount += l.amount;
    const currency = l.currency || 'VND';
    at.money[currency] = Math.round(((at.money[currency] || 0) + (l.originalAmount ?? l.amount)) * 100) / 100;
    if (note(l)) at.notes.push(note(l));
    map.set(lineKey(key), at);
  }
  return map;
}
const moneyKey = (x) => JSON.stringify(Object.entries(x?.money || {}).sort());

/*
 * Thay đổi giữa hai bộ dòng của một phiếu. Số tiền so theo nguyên tệ: chỉ đổi tỷ giá thì không phải người sửa số.
 * reasons: [{costCode, expenseType?, item?, reason}]; removedNotes: {mã: lý do bỏ}; enteredBy(costCode, expenseType).
 */
function planChanges(before, after, { reasons = [], removedNotes = {}, enteredBy = () => null } = {}) {
  const old = totals(before);
  const now = totals(after);
  const reasonOf = (x) => reasons.find((r) => r.costCode === x.costCode
    && (!r.expenseType || r.expenseType === x.expenseType) && (r.item === undefined || r.item === null || r.item === x.item))?.reason;
  return [...new Set([...old.keys(), ...now.keys()])].flatMap((key) => {
    const a = old.get(key);
    const b = now.get(key);
    const { costCode, expenseType, item } = b || a;
    const line = { costCode, expenseType, item };
    const out = [];
    if (moneyKey(a) !== moneyKey(b)) {
      out.push({
        ...line, field: 'amount', oldValue: a ? a.amount : null, newValue: b ? b.amount : null,
        reason: reasonOf(line) || (b ? null : removedNotes[costCode]), enteredBy: enteredBy(costCode, expenseType),
      });
    }
    const oldNote = a?.notes.join('\n') || null;
    const newNote = b?.notes.join('\n') || null;
    if (oldNote !== newNote) out.push({ ...line, field: 'justification', oldValue: oldNote, newValue: newNote, reason: reasonOf(line) });
    return out;
  });
}

/*
 * rows: theo thứ tự ghi. fad: người xem thuộc FAD. sends: các lần GĐNV gửi, [{at, actorName}].
 * FAD chỉ thấy số Phòng ban từ bản đã gửi: các lần sửa nội bộ gộp thành một dòng tại lần gửi, chưa gửi thì ẩn.
 * Phòng ban không thấy bản nháp FAD trước phát hành (bước 1, 2).
 * Trả về {entries, unsent: Map fieldKey -> số FAD đang được thấy}.
 */
function visibleRows(rows, { fad = false, sends = [] } = {}) {
  if (!fad) return { entries: rows.filter((r) => r.step !== 1 && r.step !== 2), unsent: new Map() };
  const times = sends.map((s) => ({ ...s, time: new Date(s.at).getTime() })).sort((a, b) => a.time - b.time);
  const entries = [];
  const merged = new Map();
  const unsent = new Map();
  for (const r of rows) {
    if (!r.internal) {
      entries.push(r);
      continue;
    }
    const at = new Date(r.createdAt).getTime();
    const n = times.findIndex((s) => s.time >= at);
    const key = fieldKey(r);
    if (n < 0) {
      if (!unsent.has(key)) unsent.set(key, r.oldValue);
      continue;
    }
    const group = `${n}|${key}`;
    const found = merged.get(group);
    if (found) {
      found.newValue = r.newValue;
      found.reason = r.reason || found.reason;
    } else {
      const entry = { ...r, action: 'SENT', createdAt: times[n].at, actorName: times[n].actorName, actorId: null, role: times[n].role || r.role };
      merged.set(group, entry);
      entries.push(entry);
    }
  }
  return {
    entries: entries.filter((e) => !same(e.oldValue, e.newValue)).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
    unsent,
  };
}

module.exports = { clean, fieldKey, lineKey, planChanges, prepareChanges, visibleRows };
