const bcrypt = require('bcryptjs');
const { pool, tx } = require('./shared/db');
const { HttpError } = require('./shared/http');
const { startFlow } = require('./modules/workflow/index');

// Phòng ban khai ở trang Danh mục; seed không tạo Phòng ban giả.
const DIVISIONS = [];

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
  { username: 'bms_officer', fullName: 'Lý Văn K (BMS_OFFICER)', roles: ['BMS_OFFICER'], divisions: [] },
  { username: 'bms_manager', fullName: 'Mai Thị L (BMS_MANAGER)', roles: ['BMS_MANAGER'], divisions: [] },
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
const WITH_EMAIL = ['fad_checker1', 'fad_accountant', 'legal', 'review_lead'];

async function insertPairs(c, table, rows) {
  for (const [code, name] of rows) {
    await c.query(`INSERT INTO ${table} (code, name) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [code, name]);
  }
}

// Dữ liệu nghiệp vụ mẫu để xem giao diện: node src/seed.js --demo
// Không đụng tài khoản đang có. Sổ biến động chỉ ghi thêm nên không xóa được dữ liệu mẫu: chỉ chạy trên Dev.
const DEMO_GROUPS = ['Khối Vận hành (mẫu)', 'Khối Kinh doanh (mẫu)', 'Khối Hỗ trợ (mẫu)'];
const DEMO_DIVISIONS = [
  ['DM-IT', 'Công nghệ thông tin (mẫu)', 0], ['DM-OPS', 'Vận hành (mẫu)', 0], ['DM-KD', 'Kinh doanh (mẫu)', 1],
  ['DM-MKT', 'Tiếp thị (mẫu)', 1], ['DM-IB', 'Ngân hàng đầu tư (mẫu)', 1], ['DM-HR', 'Nhân sự (mẫu)', 2],
  ['DM-ADM', 'Hành chính (mẫu)', 2], ['DM-RISK', 'Quản trị rủi ro (mẫu)', 2],
];
const DEMO_COSTS = [
  ['DM-SW', 'Bản quyền phần mềm'], ['DM-HW', 'Máy tính, thiết bị'], ['DM-CLOUD', 'Dịch vụ đám mây'], ['DM-NET', 'Đường truyền, viễn thông'],
  ['DM-RENT', 'Thuê văn phòng'], ['DM-UTIL', 'Điện, nước'], ['DM-TRAVEL', 'Công tác phí'], ['DM-TRAIN', 'Đào tạo'],
  ['DM-ADS', 'Quảng cáo'], ['DM-EVENT', 'Sự kiện, hội thảo'], ['DM-CONSULT', 'Tư vấn'], ['DM-STAT', 'Văn phòng phẩm'],
];
const DEMO_CENTERS = [['DM-CC1', 'Hội sở (mẫu)'], ['DM-CC2', 'Chi nhánh Hà Nội (mẫu)'], ['DM-CC3', 'Phòng giao dịch (mẫu)']];
const DEMO_SUPPLIERS = [
  ['Phần mềm', ['Công ty Phần mềm Sao Mai (mẫu)', 'Công ty Giải pháp Đám Mây Việt (mẫu)', 'Công ty Bảo mật Lá Chắn (mẫu)']],
  ['Thiết bị', ['Công ty Thiết bị Số Bình Minh (mẫu)', 'Công ty Máy văn phòng An Phát (mẫu)', 'Công ty Nội thất Gỗ Xanh (mẫu)']],
  ['Dịch vụ', ['Công ty Sự kiện Mùa Thu (mẫu)', 'Công ty Đào tạo Tri Thức (mẫu)', 'Công ty Vệ sinh Trong Lành (mẫu)']],
  ['Viễn thông', ['Công ty Đường truyền Nhanh (mẫu)', 'Công ty Tổng đài Kết Nối (mẫu)', 'Công ty Trung tâm Dữ liệu Núi (mẫu)']],
];

// Số giả ngẫu nhiên có hạt giống: chạy ở đâu cũng ra cùng một bộ dữ liệu.
function randomizer(seed) {
  let x = seed;
  return (min, max) => {
    x = (x * 48271) % 2147483647;
    return min + (x % (max - min + 1));
  };
}

async function demoUser(c, username, fullName) {
  // Tài khoản đứng tên dữ liệu mẫu: vô hiệu, mật khẩu ngẫu nhiên, không đăng nhập được.
  await c.query(
    'INSERT INTO users (username, password_hash, full_name, active) VALUES ($1,$2,$3,false) ON CONFLICT (username) DO NOTHING',
    [username, await bcrypt.hash(require('crypto').randomUUID(), 10), fullName],
  );
  return (await c.query('SELECT id FROM users WHERE username = $1', [username])).rows[0].id;
}

async function demoCatalog(c) {
  for (const name of DEMO_GROUPS) await c.query('INSERT INTO division_groups (name) VALUES ($1) ON CONFLICT DO NOTHING', [name]);
  for (const [code, name, group] of DEMO_DIVISIONS) {
    await c.query('INSERT INTO divisions (code, name, group_name) VALUES ($1,$2,$3)', [code, name, DEMO_GROUPS[group]]);
  }
  for (const [code, name] of DEMO_COSTS) {
    await c.query('INSERT INTO cost_codes (code, name, budget_level) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [code, name, 'Chi phí hoạt động']);
    for (const [division] of DEMO_DIVISIONS) {
      await c.query('INSERT INTO division_cost_codes (division, cost_code) VALUES ($1,$2) ON CONFLICT DO NOTHING', [division, code]);
    }
  }
  await insertPairs(c, 'cost_centers', DEMO_CENTERS);
  await insertPairs(c, 'projects', [['DM-PRJ1', 'Dự án nâng cấp giao dịch (mẫu)']]);
}

async function demoLines(c, planId, year, random) {
  const lines = [];
  const start = random(0, DEMO_COSTS.length - 1);
  for (let i = 0; i < 9; i += 1) {
    const [cost] = DEMO_COSTS[(start + i) % DEMO_COSTS.length];
    const [center] = DEMO_CENTERS[i % DEMO_CENTERS.length];
    const month = random(5, 90) * 1000000 + (year - 2025) * 2000000;
    const amount = month * 12;
    const expenseType = i % 5 === 4 ? 'NEW' : 'BAU';
    const r = await c.query(
      'INSERT INTO budget_lines (plan_id, cost_code, cost_center, amount, original_amount, expense_type, monthly)'
        + ' VALUES ($1,$2,$3,$4,$4,$5,$6) RETURNING id',
      [planId, cost, center, amount, expenseType, Array(12).fill(month)],
    );
    lines.push({ id: r.rows[0].id, amount, expenseType, costCode: cost });
  }
  return lines;
}

const post = (c, lineId, type, amount, ref, userId, note) => c.query(
  'INSERT INTO budget_ledger (line_id, type, amount, ref_type, ref_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)',
  [lineId, type, amount, ref[0], String(ref[1]), note, userId],
);

// Duyệt, rồi tạm giữ và thực chi theo mức dùng khác nhau; vài dòng gần hết để thấy cảnh báo.
async function demoSpending(c, planId, lines, year, userId, random) {
  for (const [i, line] of lines.entries()) {
    await post(c, line.id, 'APPROVE', line.amount, ['budget_plan', planId], userId, 'Áp dụng chính thức (mẫu)');
    const usedPercent = i === 0 ? random(91, 98) : random(10, year === 2025 ? 90 : 75);
    const used = Math.round((line.amount * usedPercent) / 100 / 1000000) * 1000000;
    const actual = Math.round((used * 0.7) / 1000000) * 1000000;
    if (!used) continue;
    const ref = ['demo_pr', planId + '-' + (i + 1)];
    await post(c, line.id, 'RESERVE', used, ref, userId, 'Tạm giữ cho đề nghị mua sắm (mẫu)');
    if (!actual) continue;
    await post(c, line.id, 'RELEASE', actual, ref, userId, 'Chuyển tạm giữ sang thực chi (mẫu)');
    await post(c, line.id, 'ACTUAL', actual, ref, userId, 'Thanh toán (mẫu)');
  }
}

async function demoAdjustments(c, lines, maker, checker) {
  const items = [
    ['SUPPLEMENT', null, lines[1].id, 50000000, 'Bổ sung do phát sinh người dùng mới (mẫu)', 'APPROVED'],
    ['TRANSFER', lines[2].id, lines[3].id, 20000000, 'Điều chuyển giữa hai mã chi phí (mẫu)', 'APPROVED'],
    ['SUPPLEMENT', null, lines[4].id, 90000000, 'Đề nghị vượt kế hoạch (mẫu)', 'REJECTED'],
  ];
  for (const [type, source, target, amount, reason, status] of items) {
    const r = await c.query(
      'INSERT INTO budget_adjustments (type, source_line_id, target_line_id, amount, reason, status, created_by, decided_by, decided_at)'
        + ' VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now()) RETURNING id',
      [type, source, target, amount, reason, status, maker, checker],
    );
    if (status !== 'APPROVED') continue;
    const ref = ['budget_adjustment', r.rows[0].id];
    if (source) await post(c, source, 'ADJUST_OUT', Math.min(amount, 1000000), ref, checker, reason);
    await post(c, target, 'ADJUST_IN', source ? Math.min(amount, 1000000) : amount, ref, checker, reason);
  }
}

async function demoPlans(c, maker, checker, random) {
  // Năm cũ đã áp dụng hết; năm kế tiếp đủ mọi trạng thái để thấy luồng xử lý.
  const next = ['DRAFT', 'PENDING', 'PENDING', 'RETURNED', 'APPROVED', 'APPROVED', 'DRAFT', null];
  const years = [[2025, () => 'ACTIVE'], [2026, (i) => (i === 7 ? 'APPROVED' : 'ACTIVE')], [2027, (i) => next[i]]];
  let count = 0;
  for (const [year, statusOf] of years) {
    let applied = 0;
    let appliedTotal = 0;
    for (const [i, [division, , group]] of DEMO_DIVISIONS.entries()) {
      let status = statusOf(i);
      if (!status) continue;
      const plan = (await c.query(
        'INSERT INTO budget_plans (year, division, note, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [year, division, 'Dữ liệu mẫu', maker],
      )).rows[0].id;
      const lines = await demoLines(c, plan, year, random);
      const total = lines.reduce((sum, l) => sum + l.amount, 0);
      let flow = null;
      if (status === 'PENDING') {
        try {
          flow = await startFlow(c, 'budget_plan', {
            division, groupName: DEMO_GROUPS[group], amount: total, hasNew: true, consultGroups: [], creatorIds: [maker],
          });
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          console.log(division + ' ' + year + ': để Nháp vì chưa gửi duyệt được (' + e.message + ')');
          status = 'DRAFT';
        }
      }
      await c.query(
        "UPDATE budget_plans SET status = $2::text, flow = $3, submitted_at = CASE WHEN $2::text <> 'DRAFT' THEN now() END,"
          + " approved_at = CASE WHEN $2::text IN ('APPROVED','ACTIVE') THEN now() END WHERE id = $1",
        [plan, status, flow && JSON.stringify(flow)],
      );
      if (status === 'RETURNED') {
        await c.query(
          "INSERT INTO approvals (entity_type, entity_id, step, actor_id, decision, comment) VALUES ('budget_plan',$1,'FAD_BUDGET',$2,'RETURN',$3)",
          [plan, checker, 'Đề nghị giải trình thêm khoản chi mới (mẫu)'],
        );
      }
      if (status === 'ACTIVE') {
        applied += 1;
        appliedTotal += total;
        await demoSpending(c, plan, lines, year, checker, random);
        if (year === 2026 && i < 3) await demoAdjustments(c, lines, maker, checker);
      }
      count += 1;
    }
    if (applied) {
      await c.query(
        'INSERT INTO budget_applications (year, reference, plan_count, total, applied_by) VALUES ($1,$2,$3,$4,$5)',
        [year, 'Văn bản phê duyệt ' + year + ' (mẫu)', applied, appliedTotal, checker],
      );
    }
  }
  return count;
}

async function demoSuppliers(c, maker, checker) {
  let n = 0;
  for (const [groupName, names] of DEMO_SUPPLIERS) {
    const group = (await c.query('INSERT INTO supplier_groups (name) VALUES ($1) RETURNING id', [groupName + ' (mẫu)'])).rows[0].id;
    for (const name of names) {
      n += 1;
      const status = n % 6 === 0 ? 'DRAFT' : 'APPROVED';
      const id = (await c.query(
        'INSERT INTO suppliers (legal_name, tax_code, address, bank_name, bank_account, group_id, approval_type, status, created_by, decided_by, decided_at)'
          + " VALUES ($1,$2,$3,$4,$5,$6,'ANNUAL',$7,$8,$9, now()) RETURNING id",
        [name, 'MAU' + String(n).padStart(7, '0'), 'Địa chỉ mẫu số ' + n + ', TP.HCM', 'Ngân hàng Mẫu', 'MAU-' + (100000 + n),
          group, status, maker, status === 'APPROVED' ? checker : null],
      )).rows[0].id;
      if (status !== 'APPROVED') continue;
      for (const k of [n % DEMO_DIVISIONS.length, (n + 3) % DEMO_DIVISIONS.length]) {
        await c.query(
          'INSERT INTO supplier_divisions (supplier_id, division, category, service_detail, frequency, created_by) VALUES ($1,$2,$3,$4,$5,$6)',
          [id, DEMO_DIVISIONS[k][0], groupName, 'Cung cấp ' + groupName.toLowerCase() + ' theo nhu cầu (mẫu)', 'Hằng quý', maker],
        );
      }
    }
  }
  return n;
}

async function demo() {
  await tx(async (c) => {
    if ((await c.query('SELECT 1 FROM divisions WHERE code = $1', [DEMO_DIVISIONS[0][0]])).rowCount) {
      throw new Error('Dữ liệu mẫu đã nạp rồi, không nạp lần nữa.');
    }
    const maker = await demoUser(c, 'demo_maker', 'Người lập (mẫu)');
    const checker = await demoUser(c, 'demo_checker', 'Người duyệt (mẫu)');
    await demoCatalog(c);
    const plans = await demoPlans(c, maker, checker, randomizer(2026));
    const suppliers = await demoSuppliers(c, maker, checker);
    console.log('Đã nạp ' + DEMO_DIVISIONS.length + ' Phòng ban, ' + plans + ' phiếu dự toán, ' + suppliers + ' nhà cung cấp (mẫu).');
  });
}

async function main() {
  if (process.env.ALLOW_SEED !== 'true') {
    throw new Error('Refusing to seed: set ALLOW_SEED=true (fake data, Dev/local only).');
  }
  if (process.argv.includes('--demo')) return demo();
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
