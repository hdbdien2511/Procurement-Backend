const bcrypt = require('bcryptjs');
const { pool, tx } = require('./shared/db');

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
  { username: 'sysadmin', fullName: 'Ngô Văn I (SUPER_ADMIN)', roles: ['SUPER_ADMIN'], divisions: [] },
  { username: 'admin', fullName: 'Đỗ Thị N (ADMIN)', roles: ['ADMIN'], divisions: [] },
  { username: 'fad_checker1', fullName: 'Phan Văn P (FAD_CHECKER_1)', roles: ['FAD_CHECKER_1'], divisions: [] },
  { username: 'fad_accountant', fullName: 'Dương Thị Q (FAD_ACCOUNTANT)', roles: ['FAD_ACCOUNTANT'], divisions: [] },
  { username: 'legal', fullName: 'Vũ Văn S (LEGAL_REVIEWER)', roles: ['LEGAL_REVIEWER'], divisions: [] },
  { username: 'review_lead', fullName: 'Hồ Thị T (REVIEW_LEAD)', roles: ['REVIEW_LEAD'], divisions: [] },
];

// Email giả cho cổng rà soát (miền .test không gửi được ra ngoài).
const WITH_EMAIL = ['req_it', 'req_kd', 'owner_it', 'owner_kd', 'fad_checker1', 'fad_accountant', 'legal', 'review_lead'];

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
      if (WITH_EMAIL.includes(u.username)) {
        await c.query('UPDATE users SET email = $2, department = COALESCE(department, $3) WHERE id = $1', [
          id, `${u.username}@example.test`, u.divisions[0] || null,
        ]);
      }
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
