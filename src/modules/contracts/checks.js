// Ràng buộc nghiệp vụ dùng chung cho khai tay và nhập từ Excel. Không phụ thuộc thư viện.
function problem(data, id = null) {
  if (data.startDate && data.endDate && data.endDate < data.startDate) return 'Ngày hết hiệu lực phải sau ngày hiệu lực.';
  if (data.parentId && data.parentId === id) return 'Hợp đồng không thể là phụ lục của chính nó.';
  const unpaid = data.milestones.find((m) => m.paidOn && (m.paidAmount === null || m.paidAmount === undefined));
  return unpaid ? `Đợt "${unpaid.title}": đã có ngày trả thì nhập số tiền đã trả.` : null;
}

const sumOf = (list, key) => list.reduce((s, m) => s + (Number(m[key]) || 0), 0);
const over = (total, limit) => total - limit > 0.005;
const vnd = (n) => n.toLocaleString('vi-VN');

// Chốt thanh toán. previous là bản đang lưu: dữ liệu cũ đã sai không chặn việc sửa chỗ khác, chỉ chặn làm sai thêm.
function paymentProblem(data, today, previous = null) {
  const old = previous?.milestones || [];
  for (const [key, label] of [['amount', 'Tổng các đợt thanh toán'], ['paidAmount', 'Tổng số tiền đã trả']]) {
    const paid = (list) => (key === 'paidAmount' ? list.filter((m) => m.paidOn) : list);
    const total = sumOf(paid(data.milestones), key);
    const notWorse = previous && !over(total, sumOf(paid(old), key)) && data.amount >= previous.amount;
    if (over(total, data.amount) && !notWorse) return `${label} (${vnd(total)}) vượt giá trị hợp đồng (${vnd(data.amount)}).`;
  }
  const known = new Set(old.map((m) => m.paidOn).filter(Boolean));
  const early = data.milestones.find((m) => m.paidOn && m.paidOn > today && !known.has(m.paidOn));
  return early ? `Đợt "${early.title}": ngày trả không được ở tương lai.` : null;
}

module.exports = { paymentProblem, problem };
