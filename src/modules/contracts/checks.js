// Ràng buộc nghiệp vụ dùng chung cho khai tay và nhập từ Excel. Không phụ thuộc thư viện.
function problem(data, id = null) {
  if (data.startDate && data.endDate && data.endDate < data.startDate) return 'Ngày hết hiệu lực phải sau ngày hiệu lực.';
  if (data.parentId && data.parentId === id) return 'Hợp đồng không thể là phụ lục của chính nó.';
  const unpaid = data.milestones.find((m) => m.paidOn && (m.paidAmount === null || m.paidAmount === undefined));
  return unpaid ? `Đợt "${unpaid.title}": đã có ngày trả thì nhập số tiền đã trả.` : null;
}

module.exports = { problem };
