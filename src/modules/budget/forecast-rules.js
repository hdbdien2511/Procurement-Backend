// Quy tắc forecast ngân sách. Không phụ thuộc DB.

// Giá trị mặc định; FAD đổi được cho từng kỳ trên app.
const DEFAULTS = { ratePct: 5, groupRates: {}, months: 3, spreadPct: 50 };
// Có từ 6 tháng số liệu mà mã chỉ phát sinh tối đa 2 tháng thì nghi là khoản trả một lần hoặc theo đợt.
const ONE_OFF = { seen: 6, spent: 2 };

const round = (n) => Math.round(n);
const sum = (list) => list.reduce((s, n) => s + n, 0);

const settingsOf = (saved) => ({ ...DEFAULTS, ...(saved || {}), groupRates: saved?.groupRates || {} });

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

  // Khoản trả một lần không tự cộng tăng giá.
  const inherited = method === 'NONE' ? 0 : settings.groupRates[groupOf(line.costCode)] ?? settings.ratePct;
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

// Lý do một Phòng ban chưa đủ điều kiện phát hành, hoặc null. lines: dòng forecast chưa loại bỏ.
function notReady(division, lines, variancePct) {
  const used = lines.filter((l) => !l.excluded && l.amount > 0);
  if (!used.length) return `${division}: chưa có forecast`;
  const missing = used.filter((l) => needsNote(l.amount, l.estimate, variancePct) && !l.note?.trim()).map((l) => l.costCode);
  return missing.length ? `${division}: thiếu giải trình ${missing.join(', ')}` : null;
}

// Chia đều cả năm thành 12 tháng, phần lẻ dồn vào tháng 12.
function spread(amount) {
  const each = Math.floor(amount / 12);
  return [...Array(11).fill(each), amount - each * 11];
}

module.exports = { DEFAULTS, changePct, compute, groupOf, needsNote, notReady, settingsOf, spread };
