// Quy kết quả đàm phán ra tiền. Thuần logic. Số dương là có lợi cho HSC.
const sum = (rows, pick) => rows.reduce((n, r) => n + pick(r), 0);
// Số ngày trả tiền bình quân theo tỷ trọng từng đợt.
const averageDays = (rows) => sum(rows, (r) => r.percent * r.days) / 100;
const advanceOf = (rows) => sum(rows, (r) => (r.advance ? r.percent : 0));

function benefitOf(d) {
  // Trả tiền chậm thêm ngày nào thì giữ được chi phí vốn của ngày đó.
  const capital = d.before.length && d.after.length
    ? (d.value * (d.rate / 100) * (averageDays(d.after) - averageDays(d.before))) / 365 : 0;
  const warranty = ((d.warrantyAfter - d.warrantyBefore) * d.warrantyYearCost) / 12;
  const priceHold = ((d.holdAfter - d.holdBefore) * d.holdYearFee * (d.priceIncrease / 100)) / 12;
  // Tiền tạm ứng bớt phải chịu rủi ro, không phải tiết kiệm.
  const riskReduced = d.before.length && d.after.length ? (d.value * (advanceOf(d.before) - advanceOf(d.after))) / 100 : 0;
  return {
    capital: Math.round(capital), warranty: Math.round(warranty), priceHold: Math.round(priceHold), riskReduced: Math.round(riskReduced),
    total: Math.round(capital) + Math.round(warranty) + Math.round(priceHold),
  };
}

// Lịch thanh toán đã nhập phải đủ 100% ở cả hai phía.
function scheduleError(d) {
  if (!d.before.length && !d.after.length) return null;
  const full = (rows) => Math.abs(sum(rows, (r) => r.percent) - 100) < 0.01;
  return full(d.before) && full(d.after) ? null : 'Lịch thanh toán trước và sau đàm phán đều phải đủ 100%.';
}

module.exports = { averageDays, benefitOf, scheduleError };
