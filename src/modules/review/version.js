// Phiên bản của hồ sơ rà soát: đổi khi nội dung người duyệt nhìn thấy đổi (vòng, bước, giá trị, tệp, bằng chứng).
const crypto = require('crypto');

const versionOf = (kase, files) => crypto.createHash('sha256').update(JSON.stringify([
  kase.status, kase.round, kase.stepIndex, kase.docType, kase.amount, kase.currency, kase.budgetCode, kase.supplierName,
  kase.sourceCaseId, kase.baselineFileId, kase.summary, kase.flow, files.map((f) => [f.id, f.sha256]),
])).digest('hex').slice(0, 16);

module.exports = { versionOf };
