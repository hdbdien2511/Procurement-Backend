const { HttpError } = require('../../shared/http');
const { audit } = require('../audit/index');
const { logMove } = require('./main-items');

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
  return {
    allowed: await allowedByDivision(c),
    divisions: await get('divisions'),
    costCodes: await get('cost_codes'),
    costCenters: await get('cost_centers'),
    projects: await get('projects'),
    expenseTypes: new Map((await c.query('SELECT code, expense_type FROM cost_codes')).rows.map((r) => [r.code, r.expense_type])),
  };
}

// Mã đã giao đơn vị quản lý thì chỉ Phòng ban thuộc đơn vị đó dùng. Mã chưa giao thì mọi Phòng ban dùng được.
const usableBy = (codes, division) => codes.filter((x) => (!x.ownerGroup && !x.ownerDivision)
  || x.ownerDivision === division.code || (!!x.ownerGroup && x.ownerGroup === division.groupName));

const OWNED = 'code, name, owner_group AS "ownerGroup", owner_division AS "ownerDivision"';
const DIVISION = 'SELECT code, group_name AS "groupName" FROM divisions';

// Phòng ban -> mã được dùng. Chưa mã nào được giao thì trả Map rỗng: không giới hạn.
async function allowedByDivision(c) {
  const codes = (await c.query(`SELECT ${OWNED} FROM cost_codes`)).rows;
  if (!codes.some((x) => x.ownerGroup || x.ownerDivision)) return new Map();
  const divisions = (await c.query(DIVISION)).rows;
  return new Map(divisions.map((d) => [d.code, new Set(usableBy(codes, d).map((x) => x.code))]));
}

async function costCodesFor(c, division) {
  const active = (await c.query(`SELECT ${OWNED} FROM cost_codes WHERE active ORDER BY code`)).rows;
  const own = (await c.query(`${DIVISION} WHERE code = $1`, [division || ''])).rows[0];
  return usableBy(active, own || { code: '' }).map(({ code, name }) => ({ code, name }));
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

// Tạo mã từ file nạp. Mã mới chưa có đơn vị quản lý nên mọi Phòng ban dùng được.
async function createCodes(c, userId, missing) {
  for (const x of missing.costCodes) {
    await c.query('INSERT INTO cost_codes (code, name, expense_type, budget_level) VALUES ($1,$2,$3,$4)', [x.code, x.name, x.expenseType, x.budgetLevel]);
    await audit(c, userId, 'CATALOG_CREATE', 'cost_codes', x.code, null, x);
  }
  for (const code of missing.costCenters) {
    await c.query('INSERT INTO cost_centers (code, name) VALUES ($1,$1)', [code]);
    await audit(c, userId, 'CATALOG_CREATE', 'cost_centers', code, null, { code, name: code });
  }
}

// Mã tạo ngay trong bảng lập ngân sách: giao luôn cho Phòng ban đang lập.
async function createOwnedCode(c, userId, x, division) {
  if ((await c.query('SELECT 1 FROM cost_codes WHERE lower(code) = lower($1)', [x.code])).rowCount) {
    throw new HttpError(409, 'DUPLICATE', `Mã ${x.code} đã có trong danh mục.`);
  }
  await createCodes(c, userId, { costCodes: [x], costCenters: [] });
  await c.query('UPDATE cost_codes SET owner_division = $2 WHERE code = $1', [x.code, division]);
}

// Bổ sung nhóm ngân sách cho mã đã có nhưng chưa khai.
async function fillBudgetLevel(c, code, budgetLevel, userId = null) {
  const r = await c.query('UPDATE cost_codes SET budget_level = $2 WHERE code = $1 AND budget_level IS NULL', [code, budgetLevel]);
  if (r.rowCount) await logMove(c, userId, code, null, budgetLevel);
}

module.exports = { CONSULT_GROUPS, EXPENSE_TYPES, activeCodes, costCodesFor, createCodes, createOwnedCode, fillBudgetLevel, findCostCode, knownCodes, usableBy };
