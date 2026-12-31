// Vòng đàm phán: xuất bản sạch gửi nhà cung cấp (10.2). Hệ thống không tự gửi.
const { createHash, randomUUID } = require('crypto');
const { getObject, putObject } = require('../../shared/storage');
const { HttpError } = require('../../shared/http');
const closing = require('./closing');
const repo = require('./repo');
const { leftovers, readZip, stripAuthors, writeZip } = require('./docx-clean');
const { CONTRACT_DOCS } = require('./rules');

const { badState, forbidden, log } = repo;
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function lockOwn(c, actor, caseId, statuses, message) {
  const kase = await repo.lockCase(c, caseId);
  if (!closing.leads(actor, kase)) throw forbidden('Chỉ người đề xuất hoặc điều phối thực hiện được.');
  if (!statuses.includes(kase.status)) throw badState(message);
  return kase;
}

async function exportBaseline(c, actor, caseId) {
  const kase = await lockOwn(c, actor, caseId, closing.BASELINE_STATUSES, 'Chỉ xuất bản gửi khi hồ sơ đã rà soát xong.');
  if (!CONTRACT_DOCS.includes(kase.docType)) throw badState('Chỉ hợp đồng, phụ lục mới xuất bản gửi nhà cung cấp.');
  const file = (await repo.filesOf(c, caseId)).find((f) => f.id === kase.baselineFileId);
  if (!file) throw badState('Chốt bản trước khi xuất.');
  if (!/\.docx$/i.test(file.name)) throw badState('Chỉ xuất được bản Word (.docx).');
  const entries = readZip(await getObject(file.objectKey));
  if (!entries) throw new HttpError(400, 'BAD_FILE', 'Không đọc được tệp Word.');
  const found = leftovers(entries);
  if (found.length) {
    throw new HttpError(409, 'NOT_CLEAN', `Tệp ${found.join(', ')}. Sửa trong Word, tải lên lại rồi chốt bản đó.`);
  }
  const data = writeZip(stripAuthors(entries));
  const name = `${kase.code}_Vong${kase.round}_${file.name}`;
  const sha256 = createHash('sha256').update(data).digest('hex');
  const objectKey = randomUUID();
  await putObject(objectKey, data, MIME);
  await c.query(
    'INSERT INTO review_exports (case_id, round, file_id, name, sha256, object_key, exported_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [caseId, kase.round, file.id, name, sha256, objectKey, actor.id],
  );
  await repo.setStatus(c, caseId, 'CHO_VENDOR');
  await repo.addMessage(c, caseId, { authorId: actor.id, body: `Đã xuất bản gửi nhà cung cấp: ${name}.`, visibility: 'SHARED' });
  await log(c, actor.id, 'VENDOR_EXPORT', caseId, { round: kase.round, sha256 });
  return { name, mime: MIME, contentBase64: data.toString('base64') };
}

// Nhà cung cấp giữ nguyên bản đã gửi: không tạo lần nộp mới.
async function vendorAgreed(c, actor, caseId) {
  const kase = await lockOwn(c, actor, caseId, ['CHO_VENDOR'], 'Hồ sơ không đang chờ nhà cung cấp.');
  await repo.setStatus(c, caseId, 'CHO_CHOT');
  await repo.addMessage(c, caseId, { authorId: actor.id, body: 'Nhà cung cấp đồng ý bản đã gửi.', visibility: 'SHARED' });
  await log(c, actor.id, 'VENDOR_AGREED', caseId, { round: kase.round });
}

module.exports = { exportBaseline, vendorAgreed };
