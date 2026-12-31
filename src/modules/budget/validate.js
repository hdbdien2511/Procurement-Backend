// Kiểm tra dòng ngân sách. Không phụ thuộc DB.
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

// Mỗi Phòng ban một phiếu còn hiệu lực mỗi năm; phiếu bị trả lại hoặc từ chối thì phiếu mới được thay thế.
// existing: phiếu chưa hủy cùng Phòng ban, năm.
const planSlot = (existing) => (!existing ? 'free' : existing.empty || ['RETURNED', 'REJECTED'].includes(existing.status) ? 'replace' : 'taken');

module.exports = { planSlot, codeErrors, expenseTypeOf, lineKey, missingCodes, sumMonths };
