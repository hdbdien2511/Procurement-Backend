const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (file) => fs.readFileSync(path.join(__dirname, '../src/modules/budget', file), 'utf8');

test('mọi nơi liệt kê phiếu đều loại bản nháp của FAD với người không quản lý kỳ', () => {
  assert.match(read('plans.js'), /if \(!seesDrafts\(user\)\) where\.push\('NOT p\.fad_draft'\)/);
  assert.match(read('dashboard.js'), /OR NOT fad_draft/);
  assert.match(read('reminders.js'), /AND NOT fad_draft/);
  assert.match(read('attachments.js'), /assertVisible/);
});

test('bản nháp chưa phát hành thì không gửi duyệt được', () => {
  assert.match(read('plans.js'), /NOT_PUBLISHED/);
});
