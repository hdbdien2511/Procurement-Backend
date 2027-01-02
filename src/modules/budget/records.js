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

// Phiếu chưa hủy của Phòng ban trong năm. empty: phiếu trống do phát hành kỳ tạo ra, chưa giao việc, chưa có tệp.
async function planInSlot(c, year, division, forUpdate = false) {
  return (await c.query(
    `SELECT p.id, p.status, p.from_cycle AS "fromCycle", (p.from_cycle AND NOT p.fad_draft AND p.status = 'DRAFT'
        AND NOT EXISTS (SELECT 1 FROM budget_lines WHERE plan_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM budget_assignments WHERE plan_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM budget_attachments WHERE plan_id = p.id)) AS empty
     FROM budget_plans p WHERE p.year = $1 AND p.division = $2 AND p.status <> 'CANCELLED'${forUpdate ? ' FOR UPDATE OF p' : ''}`,
    [year, division],
  )).rows[0];
}

// Mỗi Phòng ban một phiếu còn hiệu lực mỗi năm. Phiếu bị trả lại thì được thay bằng phiếu mới: chuyển Đã hủy, vẫn giữ để tra cứu.
// Trả về id phiếu bị thay, hoặc null nếu chưa có phiếu nào.
async function replaceReturned(c, year, division) {
  const row = await planInSlot(c, year, division, true);
  const slot = planSlot(row);
  if (slot === 'free') return null;
  if (slot === 'taken') {
    throw new HttpError(409, 'DUPLICATE', `Phòng ban ${division} đã có phiếu năm ${year} (phiếu #${row.id}).`);
  }
  // Phiếu của kỳ bị trả lại phải sửa tại chỗ, không lập phiếu khác đè lên.
  if (row.status === 'RETURNED' && row.fromCycle) {
    throw new HttpError(409, 'DUPLICATE', `Phiếu #${row.id} do kỳ ngân sách phát hành đang bị trả lại. Sửa ngay trên phiếu đó.`);
  }
  await c.query("UPDATE budget_plans SET status = 'CANCELLED' WHERE id = $1", [row.id]);
  return row.id;
}

// Hồ sơ đang chạy, cho màn hình giám sát luồng.
async function runningFlows(c) {
  const plans = (await c.query(
    `SELECT 'budget_plan' AS type, id, division, status, flow, step_index AS "stepIndex", submitted_at AS since
     FROM budget_plans WHERE status IN ('PENDING','CHO_KY')`,
  )).rows;
  const adjustments = (await c.query(
    `SELECT 'budget_adjustment' AS type, a.id, COALESCE(sp.division, tp.division) AS division, a.status, a.flow,
            a.step_index AS "stepIndex", a.created_at AS since
     FROM budget_adjustments a
     LEFT JOIN budget_lines sl ON sl.id = a.source_line_id LEFT JOIN budget_plans sp ON sp.id = sl.plan_id
     LEFT JOIN budget_lines tl ON tl.id = a.target_line_id LEFT JOIN budget_plans tp ON tp.id = tl.plan_id
     WHERE a.status = 'PENDING'`,
  )).rows;
  return [...plans, ...adjustments];
}

module.exports = { RECORD_TYPES: Object.keys(TYPES), cancelRecord, planInSlot, replaceReturned, runningFlows };
