// Chọn đường đi của một yêu cầu chi. Không phụ thuộc DB.

// CONTRACT: nghiệm thu kỳ rồi thanh toán. PROPOSAL: 03 báo giá và tờ trình. DIRECT: đặt hàng thẳng.
function routeOf({ amount, costCode, contractId }, { threshold, recurringCodes }) {
  if (contractId || recurringCodes.includes(costCode)) return 'CONTRACT';
  return amount >= threshold ? 'PROPOSAL' : 'DIRECT';
}

// Hợp đồng còn chi được: chưa hết hạn, hoặc tự gia hạn.
const contractUsable = (contract, today) => contract.autoRenew || !contract.endDate || contract.endDate >= today;

module.exports = { contractUsable, routeOf };
