// Phiếu đang ở chặng nào trong 7 bước của quy trình ngân sách v1.1. Không phụ thuộc DB.
// Trả về {current: 1..7, done, level} hoặc null khi phiếu đã hủy, bị từ chối.
function stageOf({ status, fadDraft, pack }) {
  const at = (current, extra) => ({ current, done: false, level: null, ...extra });
  if (status === 'CANCELLED' || status === 'REJECTED') return null;
  if (status === 'ACTIVE') return at(7, { done: true });
  if (fadDraft) return at(1);
  if (status === 'DRAFT' || status === 'RETURNED') return at(3);
  if (status === 'PENDING' || status === 'CHO_KY') return at(4);
  // Đã duyệt cấp Khối: tổng hợp, chờ cấp cao, hoặc chờ ban hành.
  if (pack?.status === 'PENDING') return at(6, { level: pack.level });
  if (pack?.status === 'APPROVED') return at(7);
  return at(5);
}

module.exports = { stageOf };
