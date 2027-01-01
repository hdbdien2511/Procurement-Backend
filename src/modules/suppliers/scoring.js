// Tiêu chí và cách tính điểm NCC. Hàm thuần, không đụng DB.

const STANDARD = [
  ['quality', 'Chất lượng', 15],
  ['price', 'Giá thành', 15],
  ['reputation', 'Uy tín', 10],
  ['experience', 'Kinh nghiệm', 10],
  ['service', 'Dịch vụ trước và sau bán', 10],
  ['security', 'Bảo mật ATTT', 10],
].map(([key, name, weight]) => ({ key, name, weight, standard: true }));

const EXTRA_WEIGHT = 30;

// Cấp 2 do FAD chấm, chiếm 10% tổng điểm; phần người dùng chấm (70 + 30) chiếm 90%. Hai mục bằng trọng số.
const FAD_SHARE = 10;

// Trả về thông báo lỗi, hoặc null nếu bộ tiêu chí mở rộng hợp lệ.
function validateExtra(list) {
  if (!Array.isArray(list) || list.length < 2 || list.length > 4) return 'Tiêu chí mở rộng phải có từ 2 đến 4 mục.';
  const names = new Set(STANDARD.map((c) => c.name.toLowerCase()));
  for (const c of list) {
    const name = String(c.name || '').trim().toLowerCase();
    if (!name) return 'Tên tiêu chí không được để trống.';
    if (names.has(name)) return `Tiêu chí "${c.name}" bị trùng.`;
    names.add(name);
    if (!Number.isInteger(c.weight) || c.weight < 1) return 'Trọng số là số nguyên dương.';
  }
  const total = list.reduce((s, c) => s + c.weight, 0);
  return total === EXTRA_WEIGHT ? null : `Tổng trọng số mở rộng phải bằng ${EXTRA_WEIGHT}%, hiện là ${total}%.`;
}

// Bản chụp tiêu chí đầy đủ cho một đợt đánh giá.
const snapshot = (extra) => [
  ...STANDARD,
  ...extra.map((c, i) => ({ key: `x${i + 1}`, name: c.name, weight: c.weight, standard: false })),
];

// Đủ mọi tiêu chí, mỗi tiêu chí là số nguyên 1-10. Trả về thông báo lỗi hoặc null.
function validateScores(criteria, scores) {
  for (const c of criteria) {
    const v = scores && scores[c.key];
    if (!Number.isInteger(v) || v < 1 || v > 10) return `Tiêu chí "${c.name}" cần điểm nguyên từ 1 đến 10.`;
  }
  return null;
}

// Tổng điểm x trọng số của một người, là số nguyên (bằng 100 lần điểm).
const points = (criteria, scores) => criteria.reduce((s, c) => s + scores[c.key] * c.weight, 0);

function rankOf(score) {
  if (score >= 8) return 'A';
  if (score >= 7) return 'B';
  if (score >= 6) return 'C';
  return 'A*';
}

// Trung bình những người đã chấm, cộng phần FAD nếu có, làm tròn 1 chữ số rồi xếp hạng.
// Tính bằng số nguyên để không lệch khi làm tròn.
function result(criteria, sheets, fad) {
  if (!sheets.length) return null;
  const n = sheets.length;
  const sum = sheets.reduce((s, scores) => s + points(criteria, scores), 0);
  const score = fad
    ? Math.round(((100 - FAD_SHARE) * sum + 50 * FAD_SHARE * n * (fad.document + fad.credit)) / (1000 * n)) / 10
    : Math.round(sum / (n * 10)) / 10;
  return { score, rank: rankOf(score) };
}

// Số liệu theo cột của biểu mẫu: điểm trung bình từng tiêu chí, điểm cấp 1 và cấp 2.
function summarize(criteria, sheets, fadDocument, fadCredit) {
  const round = (x) => Math.round(x * 100) / 100;
  return {
    averages: criteria.map((c) => ({
      key: c.key, name: c.name, weight: c.weight, standard: c.standard,
      score: round(sheets.reduce((s, x) => s + x[c.key], 0) / sheets.length),
    })),
    level1: round(sheets.reduce((s, x) => s + points(criteria, x), 0) / (sheets.length * 100)),
    level2: fadDocument && fadCredit ? (fadDocument + fadCredit) / 2 : null,
  };
}

// Còn người được mời chưa nộp thì phải ghi lý do trình. Trả về lý do để lưu vết, hoặc null nếu đủ người.
function missingRaterNote(invited, submitted, reason) {
  if (submitted >= invited) return { note: null };
  const text = (reason || '').trim();
  if (text.length < 10) {
    return { error: `Mới ${submitted}/${invited} người đã nộp phiếu chấm. Ghi lý do trình duyệt tối thiểu 10 ký tự.` };
  }
  return { note: `Trình khi mới ${submitted}/${invited} người chấm: ${text}` };
}

module.exports = { missingRaterNote, EXTRA_WEIGHT, FAD_SHARE, STANDARD, points, rankOf, result, snapshot, summarize, validateExtra, validateScores };
