// Duyệt đúng bản đã xem: trang gửi lên phiên bản lúc mở, lệch với hiện tại thì dừng.
const { HttpError } = require('./http');

function assertFresh(seen, current) {
  if (seen !== current) {
    throw new HttpError(409, 'STALE', 'Hồ sơ đã thay đổi từ lúc bạn mở trang. Tải lại trang để xem bản mới rồi quyết định lại.');
  }
}

module.exports = { assertFresh };
