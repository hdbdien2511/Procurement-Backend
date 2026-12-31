const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRoadmap } = require('../src/modules/platform/roadmap');

const HEAD = '| Mã | Giai đoạn | Việc | Agent | Trạng thái | Còn thiếu | Cần bạn làm | Bằng chứng |\n| :-- | :-- | :-- | :-- | :-- | :-- | :-- | :-- |\n';
const doc = (...rows) => `# Roadmap\n\n| Mã | Tính năng | TT |\n| - | - | - |\n| X | bảng khác | - |\n\n## 6\n\n${HEAD}${rows.join('\n')}\n\nĐoạn sau bảng.\n| V99 | ngoài bảng |\n`;

test('chỉ đọc bảng việc, bỏ định dạng Markdown, "-" là trống', () => {
  const { found, tasks } = parseRoadmap(doc('| <a id="v1"></a>V01 | Đợt 0 | Sửa [tệp](a.md) `x` | **Claude** | Đang làm | a \\| b | - | - |'));
  assert.equal(found, true);
  assert.deepEqual(tasks, [{ code: 'V01', stage: 'Đợt 0', title: 'Sửa tệp x', agent: 'Claude', status: 'DOING', missing: 'a | b', need: '', evidence: '' }]);
});

test('trạng thái: đủ 5 loại, chữ lạ là UNKNOWN', () => {
  const rows = ['Chưa làm', 'đang làm', 'Chờ bạn', 'Bị chặn', 'Xong', '✅'].map((s, i) => `| V${i} | G | V | A | ${s} | - | - | log |`);
  assert.deepEqual(parseRoadmap(doc(...rows)).tasks.map((t) => t.status), ['TODO', 'DOING', 'WAITING', 'BLOCKED', 'DONE', 'UNKNOWN']);
});

test('Xong không có bằng chứng thì không tính là xong', () => {
  assert.equal(parseRoadmap(doc('| V1 | G | V | A | Xong | - | - | - |')).tasks[0].status, 'UNPROVEN');
});

test('tệp xuống dòng kiểu Windows và chữ Việt tổ hợp vẫn đọc được', () => {
  const text = doc('| V1 | G | V | A | Bị chặn | - | - | - |').replace(/\n/g, '\r\n').normalize('NFD');
  assert.equal(parseRoadmap(text).tasks[0].status, 'BLOCKED');
});

test('không có bảng việc thì báo không tìm thấy', () => {
  assert.deepEqual(parseRoadmap('# Roadmap\n| Mã | Việc |\n'), { found: false, tasks: [] });
});
