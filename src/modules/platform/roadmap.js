// Đọc "bảng việc" trong roadmap.md (bảng có đủ các cột dưới đây). Hàm thuần, không chạm tệp hay DB.
const COLUMNS = {
  code: 'Mã',
  stage: 'Giai đoạn',
  title: 'Việc',
  agent: 'Agent',
  status: 'Trạng thái',
  missing: 'Còn thiếu',
  need: 'Cần bạn làm',
  evidence: 'Bằng chứng',
};

const STATUS = {
  'chưa làm': 'TODO',
  'đang làm': 'DOING',
  'chờ bạn': 'WAITING',
  'bị chặn': 'BLOCKED',
  xong: 'DONE',
};

// "\|" trong ô là ký tự gạch đứng, không phải ranh giới cột.
const cells = (line) => line.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

// Bỏ định dạng Markdown để hiển thị chữ thường; ô "-" là trống.
const plain = (s = '') => {
  const t = s.replace(/<a [^>]*><\/a>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|`/g, '').trim();
  return t === '-' ? '' : t;
};

function parseRoadmap(text) {
  const lines = text.normalize('NFC').split(/\r?\n/);
  const names = Object.values(COLUMNS);
  const start = lines.findIndex((l) => l.trim().startsWith('|') && names.every((n) => cells(l).includes(n)));
  if (start < 0) return { found: false, tasks: [] };

  const header = cells(lines[start]);
  const tasks = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.trim().startsWith('|')) break;
    const row = cells(line);
    const task = Object.fromEntries(Object.entries(COLUMNS).map(([key, name]) => [key, plain(row[header.indexOf(name)])]));
    if (!task.code) continue;
    const status = STATUS[task.status.toLowerCase()] || 'UNKNOWN';
    // Ghi "Xong" mà không có bằng chứng thì không được tính là xong.
    tasks.push({ ...task, status: status === 'DONE' && !task.evidence ? 'UNPROVEN' : status });
  }
  return { found: true, tasks };
}

module.exports = { parseRoadmap };
