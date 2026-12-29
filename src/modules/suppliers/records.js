// Hủy hồ sơ lỗi của module nhà cung cấp.
const { HttpError } = require('../../shared/http');

const TYPES = {
  supplier: { table: 'suppliers', from: ['DRAFT', 'PENDING'] },
  supplier_evaluation: { table: 'supplier_evaluations', from: ['OPEN', 'PENDING'] },
};

// Trả về trạng thái trước khi hủy.
async function cancelRecord(c, type, id, reason) {
  const { table, from } = TYPES[type];
  const row = (await c.query(`SELECT status FROM ${table} WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ.');
  if (!from.includes(row.status)) throw new HttpError(409, 'BAD_STATE', 'Chỉ hủy được hồ sơ chưa duyệt xong.');
  if (type === 'supplier') {
    const running = await c.query("SELECT id FROM supplier_evaluations WHERE supplier_id = $1 AND status IN ('OPEN','PENDING')", [id]);
    if (running.rows[0]) {
      throw new HttpError(409, 'IN_USE', `NCC đang có đợt đánh giá #${running.rows[0].id}, hãy hủy đợt đó trước.`);
    }
  }
  await c.query(`UPDATE ${table} SET status = 'CANCELLED' WHERE id = $1`, [id]);
  await c.query(`UPDATE ${table} SET decision_comment = $2 WHERE id = $1`, [id, reason]);
  return row.status;
}

module.exports = { RECORD_TYPES: Object.keys(TYPES), cancelRecord };
