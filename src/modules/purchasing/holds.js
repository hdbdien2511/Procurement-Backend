// Yêu cầu đang mở cần tờ trình trên một dòng, để bước duyệt tờ trình không giữ chỗ lần hai.
async function openProposalHolds(c, lineId) {
  const r = await c.query(
    `SELECT code, amount::float8 AS amount FROM purchase_requests
     WHERE line_id = $1 AND status = 'OPEN' AND route = 'PROPOSAL' ORDER BY id`,
    [lineId],
  );
  return r.rows;
}

module.exports = { openProposalHolds };
