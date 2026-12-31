// [ASSUMPTION] Dùng quyền sẵn có của khâu rà soát hợp đồng, không tạo quyền mới.
const VIEW = ['review.finance', 'review.legal', 'review.coordinate', 'review.audit', 'review.confirm_contract'];
const EDIT = ['review.coordinate', 'review.confirm_contract'];

module.exports = { EDIT, VIEW };
