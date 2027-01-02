// Chính sách tệp (mục 6): phần mở rộng và chữ ký nội dung, không tin Content-Type.
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_FILES = 20;
const TYPES = {
  '.pdf': { mime: 'application/pdf' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', main: 'word/document.xml' },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', main: 'xl/workbook.xml' },
  '.msg': { mime: 'application/vnd.ms-outlook' },
};
const EXTENSIONS = ['.docx', '.xlsx', '.pdf', '.msg'];
// Ảnh chỉ nhận ở nơi gọi có bật images; nhận theo chữ ký đầu tệp.
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const JPEG = Buffer.from('ffd8ff', 'hex');
const IMAGES = {
  '.png': { mime: 'image/png', magic: PNG },
  '.jpg': { mime: 'image/jpeg', magic: JPEG },
  '.jpeg': { mime: 'image/jpeg', magic: JPEG },
};
// Thư Outlook là tệp OLE có các luồng tên __substg1.0_; nhờ đó không nhầm với .doc, .xls đổi đuôi.
const OLE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const MSG_STREAM = Buffer.from('__substg1.0_', 'utf16le');

const extensionOf = (name) => (/\.[^.]*$/.exec(name)?.[0] || '').toLowerCase();

// Chỉ giữ tên tệp, bỏ đường dẫn, ký tự điều khiển và ký tự đảo chiều chữ.
const cleanName = (name) => String(name).split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim();

// Đọc danh mục cuối tệp ZIP. Trả về null nếu không phải ZIP hợp lệ.
function zipEntries(b) {
  let end = -1;
  for (let i = b.length - 22; i >= 0 && i >= b.length - 65557; i -= 1) {
    if (b.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) return null;
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) return null;
    const nameLength = b.readUInt16LE(at + 28);
    entries.push({
      encrypted: Boolean(b.readUInt16LE(at + 8) & 1),
      name: b.toString('utf8', at + 46, at + 46 + nameLength),
    });
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  return entries;
}

const fail = (code, message) => ({ code, message });

// Trả về null nếu tệp hợp lệ, ngược lại {code, message}.
function checkFile(name, data, { images = false } = {}) {
  const ext = extensionOf(name);
  const type = TYPES[ext] || (images ? IMAGES[ext] : undefined);
  if (!type) return fail('FILE_TYPE', `Tệp "${name}": chỉ nhận .docx, .xlsx, .pdf, .msg${images ? ', .jpg, .png' : ''}.`);
  if (name.length > 200) return fail('FILE_NAME', 'Tên tệp dài quá 200 ký tự.');
  if (!data.length) return fail('FILE_EMPTY', `Tệp "${name}" rỗng.`);
  if (data.length > MAX_FILE_BYTES) return fail('FILE_TOO_LARGE', `Tệp "${name}" vượt 25 MB.`);
  const wrong = fail('FILE_CONTENT', `Tệp "${name}": nội dung không đúng định dạng, có thể đã đặt mật khẩu. Vui lòng gửi bản không mã hóa.`);
  if (type.magic) return data.subarray(0, type.magic.length).equals(type.magic) ? null : wrong;
  if (ext === '.msg') return data.subarray(0, 8).equals(OLE) && data.includes(MSG_STREAM) ? null : wrong;
  if (ext === '.pdf') {
    if (data.subarray(0, 5).toString('latin1') !== '%PDF-') return wrong;
    if (data.includes('/Encrypt')) return fail('FILE_ENCRYPTED', `Tệp "${name}" có mật khẩu hoặc bị mã hóa. Vui lòng gửi bản không mã hóa.`);
    return null;
  }
  // Office đặt mật khẩu được lưu dạng OLE, không phải ZIP.
  if (data.length < 22 || data.readUInt32LE(0) !== 0x04034b50) return wrong;
  const entries = zipEntries(data);
  if (!entries) return wrong;
  if (entries.some((e) => e.encrypted)) return fail('FILE_ENCRYPTED', `Tệp "${name}" bị mã hóa.`);
  if (entries.some((e) => e.name.toLowerCase().endsWith('vbaproject.bin'))) {
    return fail('FILE_MACRO', `Tệp "${name}" chứa macro, không được nhận.`);
  }
  const names = new Set(entries.map((e) => e.name));
  return names.has('[Content_Types].xml') && names.has(type.main) ? null : wrong;
}

// Kiểm tra cả lần gửi. files: [{name, data: Buffer}]
function checkUpload(files, options) {
  if (!files.length) return fail('FILE_REQUIRED', 'Cần ít nhất một tệp.');
  if (files.length > MAX_FILES) return fail('FILE_COUNT', `Tối đa ${MAX_FILES} tệp mỗi lần gửi.`);
  if (new Set(files.map((f) => f.name.toLowerCase())).size !== files.length) return fail('FILE_DUPLICATE', 'Có hai tệp trùng tên trong một lần gửi.');
  if (files.reduce((n, f) => n + f.data.length, 0) > MAX_TOTAL_BYTES) return fail('FILE_TOO_LARGE', 'Tổng dung lượng vượt 50 MB.');
  for (const f of files) {
    const error = checkFile(f.name, f.data, options);
    if (error) return error;
  }
  return null;
}

module.exports = {
  EXTENSIONS, IMAGES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, TYPES, checkFile, checkUpload, cleanName, extensionOf,
};
