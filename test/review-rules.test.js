const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { checkDocument } = require('../src/modules/review/rule-engine');

// Đọc đúng bộ quy tắc trong migration để test nội dung thật.
const rules = [];
for (const file of fs.readdirSync(path.join(__dirname, '..', 'migrations')).filter((f) => /review_rules|review_rule/.test(f)).sort()) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', file), 'utf8');
  for (const m of sql.matchAll(/^\s*\('(\w+)', '([^']*)', '([^']*)', '([^']*)', '(\w+)', '\{([^}]*)\}'::text\[\], '(\w+)', '([^']*)', (NULL|[\d.]+)\)/gm)) {
    rules.push({ code: m[1], area: m[2], title: m[3], benefit: m[4], level: m[5], docTypes: m[6] ? m[6].split(',') : [], checkType: m[7], keywords: m[8], threshold: m[9] === 'NULL' ? null : Number(m[9]), active: true });
  }
  for (const m of sql.matchAll(/UPDATE review_rules SET keywords = '([^']*)' WHERE code = '(\w+)'/g)) rules.find((r) => r.code === m[2]).keywords = m[1];
}
for (const file of ['049_review_contract_kinds.sql']) {
  const sql = fs.readFileSync(path.join(__dirname, '..', 'migrations', file), 'utf8');
  for (const m of sql.matchAll(/SET contract_kinds = '\{([^}]*)\}' WHERE code IN \(([^)]*)\)/g)) {
    for (const code of m[2].match(/\w+/g)) rules.find((r) => r.code === code).contractKinds = m[1].split(',');
  }
}

const cases = [
  ['tạm ứng 30%, còn lại 70% (hợp lệ)', 'A1', 'Bên A tạm ứng 30% và thanh toán 70% còn lại sau nghiệm thu', 'OK'],
  ['dùng chữ "đặt cọc"', 'A1', 'Bên A đặt cọc 70% giá trị hợp đồng', 'FLAG'],
  ['dùng chữ "trả trước"', 'A1', 'Bên A trả trước 80% phí dịch vụ', 'FLAG'],
  ['"phần trăm" thay dấu %', 'A1', 'Tạm ứng 60 phần trăm giá trị', 'FLAG'],
  ['hai dấu cách giữa chữ', 'A1', 'Bên A tạm  ứng 60% giá trị', 'FLAG'],
  ['ký tự ẩn chèn giữa chữ', 'A1', 'Bên A tạm\u200b ứng 60% giá trị', 'FLAG'],
  ['xuống dòng sau dấu hai chấm', 'A1', 'Mức tạm ứng:\n60% giá trị hợp đồng', 'FLAG'],
  ['tự động được gia hạn', 'B4', 'Hợp đồng tự động được gia hạn thêm 12 tháng', 'FLAG'],
  ['mặc nhiên gia hạn', 'B4', 'Hết hạn, hợp đồng mặc nhiên gia hạn một năm', 'FLAG'],
  ['câu phủ định: không tự động gia hạn', 'B4', 'Hợp đồng không tự động gia hạn', 'OK'],
  ['phủ định: không áp dụng phạt', 'C1', 'Các bên không áp dụng phạt vi phạm', 'FLAG'],
  ['phủ định: không phải bồi thường', 'C2', 'Bên B không phải bồi thường thiệt hại', 'FLAG'],
  ['phủ định: không được đơn phương chấm dứt', 'C5', 'Bên A không được đơn phương chấm dứt hợp đồng', 'FLAG'],
  ['hai kiểu đặt dấu', 'H2', 'Hàng hóa được xem là đã nghiệm thu nếu quá 3 ngày', 'FLAG'],
  ['đơn phương đổi giá, có chữ "không" ở đầu câu', 'H1', 'Không phụ thuộc quy định khác, Bên B được đơn phương điều chỉnh giá', 'FLAG'],
  ['cấm đơn phương đổi giá (hợp lệ)', 'H1', 'Bên B không được đơn phương điều chỉnh giá', 'OK'],
  ['cam kết không chi hoa hồng (hợp lệ)', 'G2', 'Hai bên cam kết không chi hoa hồng cho bất kỳ cá nhân nào', 'OK'],
  ['hoa hồng cho cá nhân', 'G2', 'Bên B chi hoa hồng 5% cho người giới thiệu', 'FLAG'],
  ['trả vào tài khoản bên khác', 'F4', 'Bên A thanh toán vào tài khoản cá nhân của ông A', 'FLAG'],
  ['dẫn chiếu điều khoản trên web', 'H3', 'Áp dụng điều khoản chung công bố trên website của Bên B', 'FLAG'],
];

test('bộ quy tắc không bị né bằng cách viết khác hoặc câu phủ định', () => {
  const wrong = cases.filter(([, code, text, want]) => checkDocument(rules, 'HOP_DONG', text.split('\n')).find((r) => r.code === code)?.status !== want);
  assert.deepStrictEqual(wrong.map((c) => c[0]), []);
});

test('mỗi loại hợp đồng chỉ bị kiểm quy tắc liên quan', () => {
  const nda = ['Hai bên có nghĩa vụ bảo mật thông tin. Vi phạm phải bồi thường. Tranh chấp giải quyết tại Tòa án.'];
  const flagged = (kind) => checkDocument(rules, 'HOP_DONG', nda, kind).filter((r) => r.status === 'FLAG').map((r) => r.code);
  assert.deepStrictEqual(flagged('NDA'), []);
  assert.ok(flagged('MUA_HANG').includes('C4'));
  assert.ok(!flagged('SAAS').includes('C4') && !flagged('SAAS').includes('A6') && flagged('SAAS').includes('F1'));
  // Chưa rõ loại hoặc "Khác" thì áp hết.
  assert.deepStrictEqual(flagged('KHAC'), flagged(null));
  assert.ok(flagged('MUA_HANG').every((code) => flagged(null).includes(code)));
});
