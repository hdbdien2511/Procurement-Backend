const { audit } = require('../audit/index');

const EXPENSE_TYPES = ['BAU', 'NEW'];

// Nhóm thẩm định chuyên môn gắn vào mã chi phí.
const CONSULT_GROUPS = [
  { code: 'IT', name: 'Công nghệ thông tin' },
  { code: 'HR', name: 'Nhân sự' },
  { code: 'ADM', name: 'Hành chính' },
  { code: 'COM', name: 'Truyền thông' },
  { code: 'OPS', name: 'Vận hành' },
];

async function activeCodes(c) {
  const get = async (table) =>
    new Set((await c.query(`SELECT code FROM ${table} WHERE active`)).rows.map((r) => r.code));
  const allowed = new Map();
  for (const r of (await c.query('SELECT division, cost_code FROM division_cost_codes')).rows) {
    if (!allowed.has(r.division)) allowed.set(r.division, new Set());
    allowed.get(r.division).add(r.cost_code);
  }
  return {
    allowed,
    divisions: await get('divisions'),
    costCodes: await get('cost_codes'),
    costCenters: await get('cost_centers'),
    projects: await get('projects'),
    expenseTypes: new Map((await c.query('SELECT code, expense_type FROM cost_codes')).rows.map((r) => [r.code, r.expense_type])),
  };
}

// Phòng ban đã khai danh sách mã thì chỉ dùng mã trong đó, chưa khai thì dùng được mọi mã đang dùng.
const limitTo = (active, own) => (own.length ? active.filter((x) => own.includes(x.code)) : active);

async function costCodesFor(c, division) {
  const active = (await c.query('SELECT code, name FROM cost_codes WHERE active ORDER BY code')).rows;
  const own = await c.query('SELECT cost_code AS code FROM division_cost_codes WHERE division = $1', [division || '']);
  return limitTo(active, own.rows.map((x) => x.code));
}

// Không phân biệt hoa thường. Trả về mã đúng như danh mục, hoặc null nếu Phòng ban không được dùng.
async function findCostCode(c, code, division) {
  const wanted = String(code || '').trim().toLowerCase();
  return (await costCodesFor(c, division)).find((x) => x.code.toLowerCase() === wanted)?.code || null;
}

// Mọi mã đã có, kể cả mã ngừng dùng.
async function knownCodes(c) {
  const get = async (table) => new Set((await c.query(`SELECT code FROM ${table}`)).rows.map((r) => r.code));
  return { costCodes: await get('cost_codes'), costCenters: await get('cost_centers') };
}

// Tạo mã từ file nạp. allowed: Map Phòng ban -> mã được dùng, mã mới được thêm vào danh sách đó.
async function createCodes(c, userId, missing, allowed) {
  for (const x of missing.costCodes) {
    await c.query('INSERT INTO cost_codes (code, name, expense_type, budget_level) VALUES ($1,$2,$3,$4)', [x.code, x.name, x.expenseType, x.budgetLevel]);
    await audit(c, userId, 'CATALOG_CREATE', 'cost_codes', x.code, null, x);
  }
  for (const code of missing.costCenters) {
    await c.query('INSERT INTO cost_centers (code, name) VALUES ($1,$1)', [code]);
    await audit(c, userId, 'CATALOG_CREATE', 'cost_centers', code, null, { code, name: code });
  }
  for (const [division, list] of allowed) {
    for (const x of missing.costCodes) {
      if (list.has(x.code)) await c.query('INSERT INTO division_cost_codes (division, cost_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [division, x.code]);
    }
  }
}

// Bổ sung nhóm ngân sách cho mã đã có nhưng chưa khai.
async function fillBudgetLevel(c, code, budgetLevel) {
  await c.query('UPDATE cost_codes SET budget_level = $2 WHERE code = $1 AND budget_level IS NULL', [code, budgetLevel]);
}

module.exports = { CONSULT_GROUPS, EXPENSE_TYPES, activeCodes, costCodesFor, createCodes, fillBudgetLevel, findCostCode, knownCodes, limitTo };
