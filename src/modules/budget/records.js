// Hủy hồ sơ lỗi của module ngân sách. Chỉ hồ sơ chưa duyệt xong: chưa ghi sổ nên không đổi số liệu.
const { HttpError } = require('../../shared/http');
const { planSlot } = require('./validate');

const TYPES = {
  budget_plan: { table: 'budget_plans', from: ['DRAFT', 'PENDING', 'RETURNED', 'CHO_KY'] },
  budget_adjustment: { table: 'budget_adjustments', from: ['PENDING'], commentColumn: true },
};

// Trả về trạng thái trước khi hủy.
async function cancelRecord(c, type, id, reason) {
  const { table, from, commentColumn } = TYPES[type];
  const row = (await c.query(`SELECT status FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ.');
  if (!from.includes(row.status)) throw new HttpError(409, 'BAD_STATE', 'Chỉ hủy được hồ sơ chưa duyệt xong.');
  await c.query(`UPDATE ${table} SET status = 'CANCELLED' WHERE id = $1`, [id]);
  if (commentColumn) await c.query(`UPDATE ${table} SET decision_comment = $2 WHERE id = $1`, [id, reason]);
  return row.status;
}

// Mỗi Phòng ban một phiếu còn hiệu lực mỗi năm. Phiếu bị trả lại thì được thay bằng phiếu mới: chuyển Đã hủy, vẫn giữ để tra cứu.
// Trả về id phiếu bị thay, hoặc null nếu chưa có phiếu nào.
async function replaceReturned(c, year, division) {
  const row = (await c.query(
    "SELECT id, status FROM budget_plans WHERE year = $1 AND division = $2 AND status <> 'CANCELLED' FOR UPDATE",
    [year, division],
  )).rows[0];
  const slot = planSlot(row);
  if (slot === 'free') return null;
  if (slot === 'taken') {
    throw new HttpError(409, 'DUPLICATE', `Phòng ban ${division} đã có phiếu năm ${year} (phiếu #${row.id}).`);
  }
  await c.query("UPDATE budget_plans SET status = 'CANCELLED' WHERE id = $1", [row.id]);
  return row.id;
}

module.exports = { RECORD_TYPES: Object.keys(TYPES), cancelRecord, replaceReturned };
