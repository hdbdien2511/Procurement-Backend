const EXPENSE_TYPES = ['BAU', 'NEW'];
// Dòng không chọn BAU/NEW thì lấy theo mã chi phí L8.
const expenseTypeOf = (codes, l) => l.expenseType || codes.expenseTypes.get(l.costCode) || 'BAU';
const lineKey = (codes, l) => `${l.costCode}|${l.costCenter}|${l.projectCode || ''}|${expenseTypeOf(codes, l)}`;

// months: 12 số tiền nguyên tệ; số tiền cả năm là tổng, làm tròn 2 số lẻ.
const sumMonths = (months) => Math.round(months.reduce((s, m) => s + m, 0) * 100) / 100;

// Mã chi phí, Cost Center trong file nạp mà Danh mục chưa có. Mã đã ngừng dùng không tính là thiếu.
function missingCodes(lines, known) {
  const costCodes = new Map();
  const costCenters = new Set();
  for (const l of lines) {
    if (!known.costCodes.has(l.costCode) && !costCodes.has(l.costCode)) {
      costCodes.set(l.costCode, { code: l.costCode, name: l.costName || l.costCode, budgetLevel: l.budgetLevel || null, expenseType: l.expenseType || 'BAU' });
    }
    if (!known.costCenters.has(l.costCenter)) costCenters.add(l.costCenter);
  }
  return { costCodes: [...costCodes.values()], costCenters: [...costCenters] };
}

async function activeCodes(c) {
  const get = async (table) =>
    new Set((await c.query(`SELECT code FROM ${table} WHERE active`)).rows.map((r) => r.code));
  const allowed = new Map();
  for (const r of (await c.query('SELECT division, cost_code FROM division_cost_codes')).rows) {
    if (!allowed.has(r.division)) allowed.set(r.division, new Set());
    allowed.get(r.division).add(r.cost_code);
  }
  return {
    allowed,
    divisions: await get('divisions'),
    costCodes: await get('cost_codes'),
    costCenters: await get('cost_centers'),
    projects: await get('projects'),
    expenseTypes: new Map((await c.query('SELECT code, expense_type FROM cost_codes')).rows.map((r) => [r.code, r.expense_type])),
  };
}

function codeErrors(codes, division, line) {
  const errors = [];
  if (!codes.divisions.has(division)) errors.push(`Phòng ban ${division} không có hoặc đã ngừng dùng`);
  if (!codes.costCodes.has(line.costCode)) errors.push(`Mã chi phí ${line.costCode} không có hoặc đã ngừng dùng`);
  // Phòng ban chưa khai danh sách mã thì dùng được mọi mã.
  const own = codes.allowed?.get(division);
  if (own && !own.has(line.costCode)) errors.push(`Mã chi phí ${line.costCode} không thuộc Phòng ban ${division}`);
  if (!codes.costCenters.has(line.costCenter)) errors.push(`Cost Center ${line.costCenter} không có hoặc đã ngừng dùng`);
  if (line.projectCode && !codes.projects.has(line.projectCode)) {
    errors.push(`Dự án ${line.projectCode} không có hoặc đã ngừng dùng`);
  }
  return errors;
}

async function assertLines(c, division, lines) {
  const { HttpError } = require('../http');
  const codes = await activeCodes(c);
  const seen = new Map();
  lines.forEach((line, i) => {
    const errors = codeErrors(codes, division, line);
    if (errors.length) throw new HttpError(400, 'INVALID_CODE', `Dòng ${i + 1}: ${errors.join('; ')}.`);
    const key = lineKey(codes, line);
    if (seen.has(key)) {
      throw new HttpError(409, 'DUPLICATE_LINE', `Dòng ${i + 1} trùng mã chi phí, Cost Center, dự án, BAU/NEW với dòng ${seen.get(key) + 1}.`);
    }
    seen.set(key, i);
  });
}

module.exports = { EXPENSE_TYPES, activeCodes, assertLines, codeErrors, expenseTypeOf, lineKey, missingCodes, sumMonths };
