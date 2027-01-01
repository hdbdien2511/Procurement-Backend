// Quy tắc biểu quyết danh sách NCC, không phụ thuộc DB.
const MIN_MEMBERS = 3;

// Thông qua khi số đồng ý trên 50% thành viên; chốt không thông qua ngay khi không thể đạt nữa.
function tally(memberCount, votes) {
  const yes = votes.filter((v) => v.agree).length;
  const no = votes.length - yes;
  let result = null;
  if (yes * 2 > memberCount) result = 'APPROVED';
  else if ((memberCount - no) * 2 <= memberCount) result = 'REJECTED';
  return { yes, no, need: Math.floor(memberCount / 2) + 1, result };
}

module.exports = { MIN_MEMBERS, tally };
