// Nội dung tệp tổng hợp của một Phòng ban. Không phụ thuộc DB.
const { writeXlsx } = require('../../shared/xlsx');

/*
 * reference: kết quả referenceOf. prepared: Map(`mã chi phí|BAU hoặc NEW` -> số FAD chuẩn bị sẵn), rỗng thì không thêm cột.
 * Cột ngân sách năm lập để trống cho Phòng ban điền.
 */
function buildWorksheet({ year, division }, reference, prepared) {
  const withPrepared = prepared.size > 0;
  const columns = [
    { header: 'Budget Control', width: 16 },
    { header: 'Main Items', width: 24 },
    { header: 'L8_Code', width: 14 },
    { header: 'L8_Name', width: 40 },
    { header: 'BAU/NEW', width: 10 },
    { header: `Actual ${year - 1} (${reference.months}T)`, width: 18 },
    { header: `Budget ${year - 1} (Adjust)`, width: 18 },
    { header: `Budget ${year - 1} (Original)`, width: 18 },
    { header: `Total Budget ${year - 1}`, width: 18 },
    ...(withPrepared ? [{ header: `FAD chuẩn bị ${year}`, width: 18 }] : []),
    { header: `Budget ${year} đề xuất (VND)`, width: 24, input: true },
    { header: 'Giải trình', width: 40, input: true },
  ];
  const rows = reference.rows.map((r) => [
    r.expenseType === 'NEW' ? `${division}_New` : division,
    r.budgetLevel || '', r.costCode, r.costName, r.expenseType,
    r.actual, r.adjust, r.original, r.original + r.adjust,
    ...(withPrepared ? [prepared.get(`${r.costCode}|${r.expenseType}`) || 0] : []),
    '', '',
  ]);
  return { name: `ngan-sach-${division}-${year}.xlsx`, data: writeXlsx(`${division} ${year}`, columns, rows) };
}

module.exports = { buildWorksheet };
