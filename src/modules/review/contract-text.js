// Nội dung văn bản của hợp đồng đã ký: bản đã chốt, không có thì tệp Word của người đề xuất ở vòng cuối.
const { getObject } = require('../../shared/storage');
const { docxLines } = require('./compare');
const repo = require('./repo');
const { fileSet } = require('./rules');

const isWord = (f) => /\.docx$/i.test(f.name) && !f.related;

// Trả các đoạn văn; null khi không có bản Word đọc được. Lỗi kho tệp thì ném ra để lần sau đọc lại.
async function contractLines(c, caseId) {
  const kase = (await c.query('SELECT round, baseline_file_id AS "baselineFileId" FROM review_cases WHERE id = $1', [caseId])).rows[0];
  if (!kase) return null;
  const files = await repo.filesOf(c, caseId);
  const agreed = files.find((f) => f.id === kase.baselineFileId && isWord(f));
  const chosen = agreed ? [agreed] : fileSet(files, kase.round).filter(isWord);
  const lines = [];
  for (const f of chosen) {
    const buffer = await getObject(f.objectKey);
    try {
      lines.push(...(docxLines(buffer) || []));
    } catch {
      // Tệp hỏng coi như không đọc được.
    }
  }
  return lines.length ? lines : null;
}

module.exports = { contractLines };
