const bcrypt = require('bcryptjs');
const { pool, tx } = require('./db');

const ROLES = [
  ['REQUESTER', 'Đơn vị đề xuất'],
  ['BUDGET_OWNER', 'Owner Budget'],
  ['BMS_OFFICER', 'BMS - chuyên viên'],
  ['BMS_MANAGER', 'BMS - quản lý'],
  ['FAD_BUDGET', 'FAD - ngân sách'],
  ['FAD_CHECKER_1', 'FAD - kiểm soát 1'],
  ['FAD_CHECKER_2', 'FAD - kiểm soát 2'],
  ['FAD_ACCOUNTANT', 'FAD - kế toán'],
  ['FAD_TREASURY', 'FAD - thủ quỹ'],
  ['LEGAL_REVIEWER', 'Pháp chế'],
  ['DOMAIN_EXPERT', 'Chuyên gia chuyên môn'],
  ['APPROVER', 'Người phê duyệt'],
  ['EXECUTIVE', 'Lãnh đạo'],
  ['SUPPLIER_USER', 'Nhà cung cấp'],
  ['INTERNAL_AUDITOR', 'Kiểm toán nội bộ'],
  ['SYSTEM_ADMIN', 'Quản trị hệ thống'],
];

const DIVISIONS = [
  ['IT', 'Khối Công nghệ thông tin (dữ liệu giả)'],
  ['KD', 'Khối Kinh doanh (dữ liệu giả)'],
];

const COST_CODES = [
  ['CP-IT-SW', 'Phần mềm (giả)'],
  ['CP-IT-HW', 'Phần cứng (giả)'],
  ['CP-KD-MKT', 'Marketing (giả)'],
];

const COST_CENTERS = [
  ['CC-010', 'Trung tâm chi phí 010 (giả)'],
  ['CC-020', 'Trung tâm chi phí 020 (giả)'],
];

const PROJECTS = [['PRJ-EPROC', 'Dự án eProcurement (giả)']];

const USERS = [
  { username: 'req_it', fullName: 'Nguyễn Văn A (REQUESTER, IT)', roles: ['REQUESTER'], divisions: ['IT'] },
  { username: 'req_kd', fullName: 'Trần Thị B (REQUESTER, KD)', roles: ['REQUESTER'], divisions: ['KD'] },
  { username: 'owner_it', fullName: 'Lê Văn C (BUDGET_OWNER, IT)', roles: ['BUDGET_OWNER'], divisions: ['IT'] },
  { username: 'owner_kd', fullName: 'Phạm Thị D (BUDGET_OWNER, KD)', roles: ['BUDGET_OWNER'], divisions: ['KD'] },
  { username: 'bms_officer', fullName: 'Lý Văn K (BMS_OFFICER)', roles: ['BMS_OFFICER'], divisions: [] },
  { username: 'bms_manager', fullName: 'Mai Thị L (BMS_MANAGER)', roles: ['BMS_MANAGER'], divisions: [] },
  { username: 'fad_budget', fullName: 'Hoàng Văn E (FAD_BUDGET)', roles: ['FAD_BUDGET'], divisions: [] },
  { username: 'fad_budget2', fullName: 'Trịnh Văn M (FAD_BUDGET 2)', roles: ['FAD_BUDGET'], divisions: [] },
  { username: 'approver', fullName: 'Võ Thị F (APPROVER)', roles: ['APPROVER'], divisions: [] },
  { username: 'exec', fullName: 'Đặng Văn G (EXECUTIVE)', roles: ['EXECUTIVE'], divisions: [] },
  { username: 'auditor', fullName: 'Bùi Thị H (INTERNAL_AUDITOR)', roles: ['INTERNAL_AUDITOR'], divisions: [] },
  { username: 'sysadmin', fullName: 'Ngô Văn I (SYSTEM_ADMIN)', roles: ['SYSTEM_ADMIN'], divisions: [] },
];

async function insertPairs(c, table, rows) {
  for (const [code, name] of rows) {
    await c.query(`INSERT INTO ${table} (code, name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [code, name]);
  }
}

async function main() {
  if (process.env.ALLOW_SEED !== 'true') {
    throw new Error('Refusing to seed: set ALLOW_SEED=true (fake data, Dev/local only).');
  }
  const password = process.env.SEED_PASSWORD || '';
  if (password.length < 8) throw new Error('SEED_PASSWORD must be at least 8 characters.');
  const hash = await bcrypt.hash(password, 10);

  await tx(async (c) => {
    await insertPairs(c, 'roles', ROLES);
    await insertPairs(c, 'divisions', DIVISIONS);
    await insertPairs(c, 'cost_codes', COST_CODES);
    await insertPairs(c, 'cost_centers', COST_CENTERS);
    await insertPairs(c, 'projects', PROJECTS);
    for (const u of USERS) {
      const r = await c.query(
        `INSERT INTO users (username, password_hash, full_name) VALUES ($1,$2,$3)
         ON CONFLICT (username) DO UPDATE SET password_hash = EXCLUDED.password_hash RETURNING id`,
        [u.username, hash, u.fullName],
      );
      const id = r.rows[0].id;
      for (const role of u.roles) {
        await c.query('INSERT INTO user_roles (user_id, role_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, role]);
      }
      for (const d of u.divisions) {
        await c.query('INSERT INTO user_scopes (user_id, division) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, d]);
      }
    }
  });
  console.log(`Seeded ${USERS.length} fake users. Usernames: ${USERS.map((u) => u.username).join(', ')}`);
}

main()
  .then(() => pool.end())
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
