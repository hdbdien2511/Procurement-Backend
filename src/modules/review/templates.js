// Mẫu thư (mục 12). Nội dung lưu dạng văn bản thuần; mã hóa ký tự khi đưa vào HTML.
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

// Thay {{Ten_Bien}}. Biến lạ giữ nguyên để người soạn mẫu nhìn thấy.
function renderTemplate(template, vars, { html = false } = {}) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (all, key) => {
    if (!Object.prototype.hasOwnProperty.call(vars, key)) return all;
    const value = vars[key] ?? '';
    return html ? escapeHtml(value) : String(value);
  });
}

const textToHtml = (text) => escapeHtml(text).replace(/\r?\n/g, '<br>\n');

// Tiêu đề thư luôn mang mã hồ sơ và không có ký tự xuống dòng.
function mailSubject(subject, code) {
  const line = String(subject).replace(/[\r\n]+/g, ' ').trim();
  return !code || line.includes(code) ? line : `[${code}] ${line}`;
}

module.exports = { escapeHtml, mailSubject, renderTemplate, textToHtml };
