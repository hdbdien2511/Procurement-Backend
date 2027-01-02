// Main Item của mã chi phí. Các màn gom theo Main Item hiện tại của mã, kể cả năm cũ.
const renameHooks = [];

// Module giữ tên Main Item ở bảng của mình đăng ký để đổi theo, trong cùng giao dịch.
const onMainItemRenamed = (fn) => { renameHooks.push(fn); };
const mainItemRenamed = async (c, from, to) => {
  for (const fn of renameHooks) await fn(c, from, to);
};

// Theo thứ tự đã sắp, kể cả Main Item ngừng dùng.
async function mainItems(c) {
  const r = await c.query(
    `SELECT id, name, sort_order AS "sortOrder", active,
            (SELECT count(*) FROM cost_codes WHERE budget_level = main_items.name)::int AS "codeCount"
     FROM main_items ORDER BY sort_order, name`,
  );
  return r.rows;
}

const logMove = (c, userId, code, from, to) => c.query(
  'INSERT INTO main_item_moves (cost_code, from_item, to_item, moved_by) VALUES ($1,$2,$3,$4)',
  [code, from, to, userId],
);

// Chuyển các mã sang một Main Item (null là bỏ khỏi Main Item) và ghi nhật ký. Trả về các mã đã đổi.
async function setMainItem(c, userId, codes, name) {
  const rows = (await c.query('SELECT code, budget_level FROM cost_codes WHERE code = ANY($1) FOR UPDATE', [codes])).rows;
  const changed = rows.filter((r) => r.budget_level !== name);
  if (!changed.length) return [];
  await c.query('UPDATE cost_codes SET budget_level = $1 WHERE code = ANY($2)', [name, changed.map((r) => r.code)]);
  for (const r of changed) await logMove(c, userId, r.code, r.budget_level, name);
  return changed.map((r) => ({ code: r.code, from: r.budget_level }));
}

module.exports = { logMove, mainItemRenamed, mainItems, onMainItemRenamed, setMainItem };
