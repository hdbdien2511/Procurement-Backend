// Thay đổi từ bản đầu đến bản ký và đề xuất quy tắc từ các thay đổi đó. Thuần logic.
const { changedRows } = require('./compare');
const { benefitOf } = require('./negotiation');
const { changeFlags, checkDocument, norm } = require('./rule-engine');

const ROWS_KEPT = 200;
const TEXT_KEPT = 600;
const isWord = (f) => /\.docx$/i.test(f.name);
const newest = (files) => [...files].sort((a, b) => b.round - a.round || b.id - a.id)[0];

// Cặp (bản nộp đầu, bản cuối) của từng tệp. Bản cuối: bản ký dạng Word, không có thì bản người đề xuất sửa sau cùng.
function finalPairs(files) {
  const own = files.filter((f) => f.kind === 'REQUESTER' && !f.related && isWord(f));
  if (!own.length) return [];
  const first = Math.min(...own.map((f) => f.round));
  const starts = own.filter((f) => f.round === first);
  const later = own.filter((f) => f.round > first);
  const signed = files.filter((f) => f.kind === 'SIGNED' && isWord(f));
  return starts.map((base) => {
    const same = (list) => newest(list.filter((f) => f.name.toLowerCase() === base.name.toLowerCase()));
    // Chỉ có một văn bản thì đổi tên vẫn ghép được.
    const only = (list) => (starts.length === 1 ? newest(list) : undefined);
    return { base, target: same(signed) || only(signed) || same(later) || only(later) || null };
  });
}

// before, after: các dòng của bản đầu và bản cuối.
function outcomeOf(before, after, rules, docType, kind) {
  const rows = changedRows(before, after);
  const flagged = (lines) => checkDocument(rules, docType, lines, kind).filter((r) => r.status === 'FLAG');
  const start = flagged(before);
  const end = flagged(after);
  const brief = (list) => list.map(({ code, title, level }) => ({ code, title, level }));
  const count = (type) => changeFlags([{ active: true, checkType: type, title: type }], rows).length
    && rows.filter((r) => changeFlags([{ active: true, checkType: type, title: type }], [r]).length).length;
  return {
    total: rows.length,
    money: count('CHANGE_MONEY'),
    percent: count('CHANGE_PERCENT'),
    time: count('CHANGE_TIME'),
    resolved: brief(start.filter((a) => !end.some((b) => b.code === a.code))),
    remaining: brief(end),
    changes: rows.slice(0, ROWS_KEPT).map((r) => [r.before.slice(0, TEXT_KEPT), r.after.slice(0, TEXT_KEPT)]),
  };
}

// Cụm 4-6 từ trong một mệnh đề; bỏ cụm có số để không lấy số tiền, ngày, tài khoản.
function phrases(text) {
  const out = new Set();
  for (const clause of norm(text).split(/[.,;:()"“”|/]+/)) {
    const words = clause.split(' ').filter(Boolean);
    for (let size = 4; size <= 6; size += 1) {
      for (let i = 0; i + size <= words.length; i += 1) {
        const phrase = words.slice(i, i + size).join(' ');
        if (!/\d/.test(phrase)) out.add(phrase);
      }
    }
  }
  return out;
}

const run = (phrase) => phrase.split(' ').map((_, i, w) => w.slice(i, i + 3).join(' ')).filter((s) => s.split(' ').length === 3);
const overlaps = (a, b) => run(a).some((s) => b.includes(s));

const MIN_CASES = 2;
const NOISY_CASES = 3;
const LIMIT = 10;

// outcomes: [{caseId, data}]. Trả đề xuất, người điều phối quyết định; không tự thêm quy tắc.
function suggest(outcomes, rules, dismissed = []) {
  const keysOf = (list) => list.flatMap((r) => norm(r.keywords || '').split(',').map((k) => k.trim()).filter(Boolean));
  const known = keysOf(rules);
  // Đoạn đã bị một quy tắc cùng loại bắt thì không đề xuất thêm từ đoạn đó.
  const handled = { FORBID: keysOf(rules.filter((r) => r.checkType === 'FORBID')), REQUIRE: keysOf(rules.filter((r) => r.checkType === 'REQUIRE')) };
  const caught = (type, text) => handled[type].some((k) => norm(text).includes(k));
  const covered = (phrase) => known.some((k) => phrase.includes(k) || k.includes(phrase));
  const seen = new Map();
  const add = (type, phrase, caseId, example) => {
    const key = `${type}:${phrase}`;
    if (!seen.has(key)) seen.set(key, { key, type, phrase, cases: new Set(), example });
    seen.get(key).cases.add(caseId);
  };
  for (const { caseId, data } of outcomes) {
    for (const [before, after] of data.changes || []) {
      const a = phrases(before);
      const b = phrases(after);
      if (!caught('FORBID', before)) for (const p of a) if (!b.has(p) && !norm(after).includes(p)) add('FORBID', p, caseId, before);
      if (!caught('REQUIRE', after)) for (const p of b) if (!a.has(p) && !norm(before).includes(p)) add('REQUIRE', p, caseId, after);
    }
  }
  const out = [];
  const ranked = [...seen.values()]
    .filter((s) => s.cases.size >= MIN_CASES && !covered(s.phrase))
    .sort((x, y) => y.cases.size - x.cases.size || y.phrase.length - x.phrase.length);
  const taken = [];
  for (const s of ranked) {
    // Các cụm chồng nhau, hoặc lấy từ cùng một đoạn của cùng các hợp đồng, chỉ đề xuất một lần.
    if (taken.some((t) => t.type === s.type && (overlaps(t.phrase, s.phrase) || (t.example === s.example && t.cases.size === s.cases.size)))) continue;
    taken.push(s);
    if (dismissed.includes(s.key)) continue;
    out.push({ key: s.key, type: s.type, phrase: s.phrase, cases: s.cases.size, example: s.example.slice(0, 300) });
    if (out.length === LIMIT) break;
  }
  // Quy tắc hay bị chấp nhận ở bản ký: có thể đang báo nhầm.
  const stats = new Map();
  for (const { data } of outcomes) {
    for (const [list, field] of [[data.remaining, 'kept'], [data.resolved, 'fixed']]) {
      for (const r of list || []) {
        if (!stats.has(r.code)) stats.set(r.code, { code: r.code, title: r.title, kept: 0, fixed: 0 });
        stats.get(r.code)[field] += 1;
      }
    }
  }
  for (const s of stats.values()) {
    const key = `NOISY:${s.code}`;
    if (s.kept >= NOISY_CASES && s.kept / (s.kept + s.fixed) >= 0.8 && !dismissed.includes(key) && rules.some((r) => r.code === s.code && r.active)) {
      out.push({ key, type: 'NOISY', code: s.code, phrase: s.title, cases: s.kept });
    }
  }
  return out;
}

// rows: hợp đồng đã ký kèm ảnh chụp. Chênh lệch giá trị chỉ tính khi có cả số đề nghị và số ký.
function totals(rows) {
  const sum = (pick) => rows.reduce((n, r) => n + (pick(r) || 0), 0);
  const amounts = new Map();
  for (const r of rows) {
    if (r.amount === null || r.signedAmount === null || !r.currency) continue;
    if (!amounts.has(r.currency)) amounts.set(r.currency, { currency: r.currency, contracts: 0, proposed: 0, signed: 0 });
    const a = amounts.get(r.currency);
    a.contracts += 1;
    a.proposed += r.amount;
    a.signed += r.signedAmount;
  }
  const deals = new Map();
  for (const r of rows) {
    if (!r.negotiation) continue;
    const currency = r.currency || 'VND';
    if (!deals.has(currency)) deals.set(currency, { currency, contracts: 0, capital: 0, warranty: 0, priceHold: 0, riskReduced: 0, total: 0 });
    const d = deals.get(currency);
    const b = benefitOf(r.negotiation);
    d.contracts += 1;
    for (const k of Object.keys(b)) d[k] += b[k];
  }
  return {
    deals: [...deals.values()],
    contracts: rows.length,
    changed: rows.filter((r) => r.data.total > 0).length,
    notCompared: rows.filter((r) => r.data.total === null).length,
    changes: sum((r) => r.data.total),
    money: sum((r) => r.data.money),
    percent: sum((r) => r.data.percent),
    time: sum((r) => r.data.time),
    resolved: sum((r) => r.data.resolved?.length),
    remaining: sum((r) => r.data.remaining?.length),
    amounts: [...amounts.values()],
  };
}

module.exports = { finalPairs, outcomeOf, suggest, totals };
