// Giải mã, kiểm tra và quét mã độc tệp gửi lên dạng base64. Chạy trước giao dịch ghi.
const { createHash } = require('crypto');
const { IMAGES, MAX_FILE_BYTES, TYPES, checkUpload, cleanName, extensionOf } = require('./file-policy');
const { HttpError } = require('./http');
const { scanBuffer } = require('./scan');

function decode(file) {
  const text = String(file.contentBase64);
  const name = cleanName(file.name);
  if (text.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new HttpError(400, 'FILE_TOO_LARGE', `Tệp "${name}" vượt 25 MB.`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new HttpError(400, 'FILE_CONTENT', `Tệp "${name}": dữ liệu base64 không hợp lệ.`);
  return { name, data: Buffer.from(text, 'base64') };
}

// files: [{name, data: Buffer}]
async function inspect(files, options) {
  const error = checkUpload(files, options);
  if (error) throw new HttpError(400, error.code, error.message);
  const out = [];
  for (const f of files) {
    let scanStatus;
    try {
      scanStatus = await scanBuffer(f.data);
    } catch (e) {
      console.error('Virus scan failed:', e.message);
      throw new HttpError(503, 'SCAN_ERROR', 'Chưa quét được mã độc nên không nhận tệp. Vui lòng thử lại sau.');
    }
    if (scanStatus === 'INFECTED') throw new HttpError(400, 'FILE_INFECTED', `Tệp "${f.name}" bị phát hiện mã độc.`);
    out.push({
      name: f.name, data: f.data, size: f.data.length, scanStatus, mime: (TYPES[extensionOf(f.name)] || IMAGES[extensionOf(f.name)]).mime,
      sha256: createHash('sha256').update(f.data).digest('hex'),
    });
  }
  return out;
}

const prepare = (list, options) => inspect(list.map(decode), options);

module.exports = { inspect, prepare };
