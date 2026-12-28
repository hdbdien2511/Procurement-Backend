async function activeRates(c) {
  const r = await c.query('SELECT code, rate::float8 AS rate FROM currencies WHERE active');
  return new Map(r.rows.map((x) => [x.code, x.rate]));
}

// amount gửi lên là nguyên tệ; amount trả về là VND, tỷ giá lấy phía server.
function priceLine(rates, line) {
  const currency = line.currency || 'VND';
  const fxRate = rates.get(currency);
  if (!fxRate) return null;
  return { ...line, currency, fxRate, originalAmount: line.amount, amount: Math.round(line.amount * fxRate) };
}

module.exports = { activeRates, priceLine };
