// Lỗi mặc định của zod là tiếng Anh kèm tên trường kỹ thuật: đổi sang câu người dùng sửa được.
const LABELS = {
  address: 'Địa chỉ', amount: 'Số tiền', bankAccount: 'Số tài khoản', bankName: 'Ngân hàng', body: 'Nội dung', budgetCode: 'Mã ngân sách',
  code: 'Mã', comment: 'Ý kiến', costCenter: 'Cost Center', costCode: 'Mã chi phí', division: 'Phòng ban', divisions: 'Phòng ban',
  documentNo: 'Số văn bản', email: 'Email', files: 'Tệp đính kèm', fullName: 'Họ tên', groupId: 'Nhóm', legalName: 'Tên pháp lý', lines: 'Dòng ngân sách',
  name: 'Tên', neededBy: 'Ngày cần ký', note: 'Ghi chú', password: 'Mật khẩu', reason: 'Lý do', roles: 'Vai trò', signedDate: 'Ngày ký', signer: 'Người ký',
  taxCode: 'Mã số thuế', title: 'Tiêu đề', username: 'Tên đăng nhập', year: 'Năm',
};
// Câu mặc định của zod. Câu do mã tự đặt (tiếng Việt) thì giữ nguyên.
const DEFAULT = /^(Required$|Expected |Invalid|String must |Number must |Array must |Unrecognized )/;

function describe(issue) {
  const { code, minimum, maximum, type } = issue;
  const unit = type === 'string' ? ' ký tự' : type === 'array' ? ' mục' : '';
  if (code === 'too_small') {
    if (type === 'number') return issue.inclusive ? `phải từ ${minimum} trở lên` : `phải lớn hơn ${minimum}`;
    return Number(minimum) <= 1 ? 'không được để trống' : `cần ít nhất ${minimum}${unit}`;
  }
  if (code === 'too_big') return type === 'number' ? `không được quá ${maximum}` : `tối đa ${maximum}${unit}`;
  if (code === 'invalid_type' && ['undefined', 'null'].includes(issue.received)) return 'chưa nhập';
  return 'không hợp lệ';
}

function issueText(issue) {
  const path = issue.path || [];
  const key = [...path].reverse().find((k) => typeof k === 'string');
  const row = path.find((k) => typeof k === 'number');
  const where = [row === undefined ? null : `Dòng ${row + 1}`, LABELS[key] || key].filter(Boolean).join(', ');
  if (!DEFAULT.test(issue.message)) return issue.message;
  return where ? `${where}: ${describe(issue)}.` : `Dữ liệu ${describe(issue)}.`;
}

const validationText = (error) => [...new Set(error.issues.map(issueText))].join(' ');

module.exports = { validationText };
