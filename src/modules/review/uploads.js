// Giải mã, kiểm tra, quét mã độc và lưu tệp.
const { createHash, randomUUID } = require('crypto');
const { HttpError } = require('../../shared/http');
const { scanBuffer } = require('../../shared/scan');
const { putObject } = require('../../shared/storage');
const { MAX_FILE_BYTES, TYPES, checkUpload, cleanName, extensionOf } = require('./file-policy');

function decode(file) {
  const text = String(file.contentBase64);
  const name = cleanName(file.name);
  if (text.length > Math.ceil(MAX_FILE_BYTES / 3) * 4) throw new HttpError(400, 'FILE_TOO_LARGE', `Tệp "${name}" vượt 25 MB.`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new HttpError(400, 'FILE_CONTENT', `Tệp "${name}": dữ liệu base64 không hợp lệ.`);
  return { name, data: Buffer.from(text, 'base64') };
}

// files: [{name, data: Buffer}]. Chạy trước giao dịch ghi.
async function inspect(files) {
  const error = checkUpload(files);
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
      name: f.name, data: f.data, size: f.data.length, scanStatus, mime: TYPES[extensionOf(f.name)].mime,
      sha256: createHash('sha256').update(f.data).digest('hex'),
    });
  }
  return out;
}

const prepare = (list) => inspect(list.map(decode));

async function insertRow(c, caseId, f, meta) {
  await c.query(
    `INSERT INTO review_files (case_id, name, name_key, round, seq, kind, sha256, size, mime, object_key, scan_status, uploaded_by, channel, visibility, stale)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [caseId, f.name, f.name.toLowerCase(), meta.round, meta.seq, meta.kind, f.sha256, f.size, f.mime, f.objectKey, f.scanStatus,
      meta.uploadedBy, meta.channel, meta.visibility, Boolean(meta.stale)],
  );
}

// Tệp của người đề xuất: seq 0, chia sẻ.
async function saveRequesterFiles(c, caseId, files, { round, uploadedBy, channel }) {
  for (const f of files) {
    const objectKey = randomUUID();
    await putObject(objectKey, f.data, f.mime);
    await insertRow(c, caseId, { ...f, objectKey }, { round, seq: 0, kind: 'REQUESTER', uploadedBy, channel, visibility: 'SHARED' });
  }
}

// Bản góp ý: nội bộ, seq tăng dần trong vòng. Gọi khi đã khóa hồ sơ.
async function nextSeq(c, caseId, round) {
  const r = await c.query('SELECT COALESCE(max(seq), 0) AS n FROM review_files WHERE case_id = $1 AND round = $2', [caseId, round]);
  return r.rows[0].n + 1;
}

async function saveReviewerFiles(c, kase, files, { basedOnRound, uploadedBy, channel }) {
  let seq = await nextSeq(c, kase.id, basedOnRound);
  for (const f of files) {
    const objectKey = randomUUID();
    await putObject(objectKey, f.data, f.mime);
    await insertRow(c, kase.id, { ...f, objectKey }, {
      round: basedOnRound, seq, kind: 'REVIEWER', uploadedBy, channel, visibility: 'INTERNAL', stale: basedOnRound < kase.round,
    });
    seq += 1;
  }
}

module.exports = { insertRow, inspect, nextSeq, prepare, saveRequesterFiles, saveReviewerFiles };
