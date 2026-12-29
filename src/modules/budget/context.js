// Gom dữ liệu hồ sơ ngân sách mà động cơ luồng duyệt cần để chọn mẫu và điều kiện.
async function flowContext(c, { division, amount, lines, creatorIds }) {
  const r = await c.query('SELECT group_name AS "groupName" FROM public_divisions WHERE code = $1', [division]);
  return {
    division,
    groupName: r.rows[0]?.groupName || null,
    amount,
    hasNew: lines.some((l) => l.expenseType === 'NEW'),
    consultGroups: [...new Set(lines.map((l) => l.consultGroup).filter(Boolean))],
    creatorIds,
  };
}

async function adjustmentLines(c, ids) {
  const r = await c.query(
    `SELECT l.expense_type AS "expenseType", cc.consult_group AS "consultGroup"
     FROM budget_lines l LEFT JOIN public_cost_codes cc ON cc.code = l.cost_code WHERE l.id = ANY($1)`,
    [ids],
  );
  return r.rows;
}

module.exports = { adjustmentLines, flowContext };
