// Quy tắc forecast ngân sách. Không phụ thuộc DB.

// Giá trị mặc định; FAD đổi được cho từng kỳ trên app.
// outlookRatePct: tỷ lệ tăng mỗi năm của định hướng, null là theo tỷ lệ chung. required: ô bắt buộc điền trước khi trình.
const REQUIRED = { basis: 'cơ sở ước tính', factors: 'yếu tố cấu thành chi phí', khoiAmount: 'ngân sách Khối đề xuất', khoiFactors: 'yếu tố cấu thành của Khối' };
const OUTLOOK_YEARS = 3;
const DEFAULTS = { ratePct: 5, groupRates: {}, months: 3, spreadPct: 50, outlookRatePct: null, required: ['basis', 'factors'] };
// Có từ 6 tháng số liệu mà mã chỉ phát sinh tối đa 2 tháng thì nghi là khoản trả một lần hoặc theo đợt.
const ONE_OFF = { seen: 6, spent: 2 };

const round = (n) => Math.round(n);
const sum = (list) => list.reduce((s, n) => s + n, 0);

// Cột Khối khóa ở bước FAD lập nên không bắt buộc, kể cả khi kỳ cũ đã lưu.
const settingsOf = (saved) => ({
  ...DEFAULTS, ...(saved || {}), groupRates: saved?.groupRates || {},
  required: (saved?.required || DEFAULTS.required).filter((k) => !k.startsWith('khoi')),
});

// Nhóm mã là phần trước dấu gạch dưới: HWM_1.2 thuộc nhóm HWM.
const groupOf = (costCode) => costCode.split(/[_.]/)[0];

const oneOff = (actuals, lastMonth) => {
  const spent = actuals.slice(0, lastMonth).filter((n) => n !== 0).length;
  return lastMonth >= ONE_OFF.seen && spent > 0 && spent <= ONE_OFF.spent;
};

/*
 * line: {costCode, actuals[12], method, months, ratePct, manualEstimate, override}. Ô null là theo mặc định.
 * lastMonth: tháng cuối có số thực chi của Phòng ban; các tháng sau đó phải ước.
 * Trả về số đã tính kèm cảnh báo.
 */
function compute(line, lastMonth, saved) {
  const settings = settingsOf(saved);
  const toDate = round(sum(line.actuals.slice(0, lastMonth)));
  const suspected = oneOff(line.actuals, lastMonth);
  const method = line.method || (suspected ? 'NONE' : 'AVERAGE');
  const wanted = line.months || settings.months;
  const window = line.actuals.slice(0, lastMonth).slice(-wanted);
  const runRate = window.length ? sum(window) / window.length : 0;
  const remaining = 12 - lastMonth;
  let estimate = toDate;
  if (method === 'AVERAGE') estimate = round(toDate + runRate * remaining);
  if (method === 'MANUAL') estimate = round(line.manualEstimate || 0);

  // Ưu tiên tỷ lệ của dòng, rồi của Main Item (mã chưa có Main Item thì theo đầu mã), rồi của kỳ.
  const inherited = settings.groupRates[line.mainItem || groupOf(line.costCode)] ?? settings.ratePct;
  const ratePct = line.ratePct ?? inherited;
  const auto = round(estimate * (1 + ratePct / 100));
  const amount = line.override === null || line.override === undefined ? auto : round(line.override);

  const warnings = [];
  if (suspected) warnings.push('ONE_OFF');
  if (!line.actuals.some((n) => n !== 0)) warnings.push('NO_ACTUAL');
  else {
    if (remaining > 0 && method === 'AVERAGE') {
      if (lastMonth < settings.months) warnings.push('FEW_MONTHS');
      if (runRate > 0 && window.some((n) => Math.abs(n - runRate) > (runRate * settings.spreadPct) / 100)) warnings.push('VOLATILE');
    }
  }
  return { toDate, method, windowMonths: wanted, runRate: round(runRate), estimate, ratePct, auto, amount, warnings };
}

const changePct = (amount, estimate) => (estimate > 0 ? Math.round(((amount - estimate) / estimate) * 1000) / 10 : null);

// Phải giải trình khi tăng quá ngưỡng so với ước năm trước, hoặc là khoản mới chưa có số năm trước.
const needsNote = (amount, estimate, variancePct) => (amount > 0 && (estimate <= 0 || changePct(amount, estimate) > variancePct));

const filled = (v) => v !== null && v !== undefined && String(v).trim() !== '';

// Ô bắt buộc còn trống của một dòng. Đủ 12 tháng thực chi thì không cần cơ sở ước tính.
function missingFields(line, required, lastMonth) {
  const sheet = line.sheet || {};
  const values = { basis: lastMonth >= 12 ? 'đủ' : sheet.basis, factors: line.note, khoiAmount: sheet.khoiAmount, khoiFactors: sheet.khoiFactors };
  return required.filter((k) => k in values && !filled(values[k]));
}

/*
 * Các cột suy ra của một dòng trong bảng lập ngân sách.
 * ctx: {lastMonth, settings, payments[12], reference {original, adjustment, priorActual} hoặc null, budget: ngân sách đã duyệt năm trước}.
 */
function sheetOf(line, ctx) {
  const settings = settingsOf(ctx.settings);
  const sheet = line.sheet || {};
  const pay = compute({ costCode: line.costCode, actuals: ctx.payments, months: line.months, ratePct: 0 }, ctx.lastMonth, settings);
  const payForecast = filled(sheet.payForecast) ? round(sheet.payForecast) : pay.estimate - pay.toDate;
  const toDate = round(sum(line.actuals.slice(0, ctx.lastMonth)));
  const original = ctx.reference ? ctx.reference.original : ctx.budget || 0;
  const adjustment = ctx.reference?.adjustment || 0;
  const total = original + adjustment;
  const rate = settings.outlookRatePct ?? settings.ratePct;
  let previous = line.amount || 0;
  const outlook = Array.from({ length: OUTLOOK_YEARS }, (_, i) => {
    const typed = sheet.outlook?.[i];
    previous = filled(typed) ? round(typed) : round(previous * (1 + rate / 100));
    return previous;
  });
  return {
    payment: { toDate: pay.toDate, forecast: payForecast, total: pay.toDate + payForecast },
    expense: { toDate, forecast: (line.estimate || 0) - toDate, total: line.estimate || 0 },
    budget: { original, adjustment, total, usedPct: total > 0 ? Math.round(((line.estimate || 0) / total) * 1000) / 10 : null },
    priorActual: ctx.reference?.priorActual || 0,
    outlook,
  };
}

// Lý do một Phòng ban chưa đủ điều kiện phát hành, hoặc null. lines: dòng forecast chưa loại bỏ.
function notReady(division, lines, variancePct, required = [], lastMonth = 12) {
  const used = lines.filter((l) => !l.excluded && l.amount > 0);
  if (!used.length) return `${division}: chưa có forecast`;
  const missing = used.filter((l) => needsNote(l.amount, l.estimate, variancePct) && !l.note?.trim()).map((l) => l.costCode);
  if (missing.length) return `${division}: thiếu giải trình ${missing.join(', ')}`;
  const empty = used.map((l) => [l.costCode, missingFields(l, required, lastMonth)]).filter(([, f]) => f.length);
  return empty.length ? `${division}: còn ${empty.length} mã chưa điền đủ (${empty.slice(0, 5).map(([code, f]) => `${code}: ${f.map((k) => REQUIRED[k]).join(', ')}`).join('; ')})` : null;
}

// Chia đều cả năm thành 12 tháng, phần lẻ dồn vào tháng 12.
function spread(amount) {
  const each = Math.floor(amount / 12);
  return [...Array(11).fill(each), amount - each * 11];
}

module.exports = { DEFAULTS, OUTLOOK_YEARS, changePct, compute, groupOf, missingFields, needsNote, notReady, settingsOf, sheetOf, spread };
