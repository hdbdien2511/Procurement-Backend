// Lưu tệp hồ sơ. Kiểm tra và quét mã độc ở shared/upload.
const { randomUUID } = require('crypto');
const { putObject } = require('../../shared/storage');
const { inspect, prepare } = require('../../shared/upload');

async function insertRow(c, caseId, f, meta) {
  await c.query(
    `INSERT INTO review_files (case_id, name, name_key, round, seq, kind, sha256, size, mime, object_key, scan_status, uploaded_by, channel, visibility, stale, related)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [caseId, f.name, f.name.toLowerCase(), meta.round, meta.seq, meta.kind, f.sha256, f.size, f.mime, f.objectKey, f.scanStatus,
      meta.uploadedBy, meta.channel, meta.visibility, Boolean(meta.stale), Boolean(f.related)],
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

// Bản đã ký: chia sẻ, gắn với vòng hiện tại. Gọi khi đã khóa hồ sơ.
async function saveSignedFiles(c, kase, files, uploadedBy) {
  let seq = await nextSeq(c, kase.id, kase.round);
  for (const f of files) {
    const objectKey = randomUUID();
    await putObject(objectKey, f.data, f.mime);
    await insertRow(c, kase.id, { ...f, objectKey }, { round: kase.round, seq, kind: 'SIGNED', uploadedBy, channel: 'PORTAL', visibility: 'SHARED' });
    seq += 1;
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

module.exports = { insertRow, inspect, nextSeq, prepare, saveRequesterFiles, saveReviewerFiles, saveSignedFiles };
