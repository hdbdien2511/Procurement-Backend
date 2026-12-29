// Hủy hồ sơ lỗi của module ngân sách. Chỉ hồ sơ chưa duyệt xong: chưa ghi sổ nên không đổi số liệu.
const { HttpError } = require('../../shared/http');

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

module.exports = { RECORD_TYPES: Object.keys(TYPES), cancelRecord };
