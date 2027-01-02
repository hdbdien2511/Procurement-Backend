// Canh ranh giới Modular Monolith (xem modules.md). Không cần npm install hay PostgreSQL.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const slash = (p) => p.split(path.sep).join('/');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const files = walk(path.join(root, 'src')).map((f) => slash(path.relative(root, f))).filter((f) => f.endsWith('.js'));
const moduleOf = (f) => f.match(/^src\/modules\/([^/]+)\//)?.[1] || null;
const requiresOf = (f) => [...read(f).matchAll(/require\('(\.\.?\/[^']+)'\)/g)]
  .map((m) => slash(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]))))
  .map((t) => (files.includes(`${t}.js`) ? `${t}.js` : null))
  .filter(Boolean);

// Bảng nào thuộc module nào. Chỉ module đó được đọc, ghi.
const OWNS = {
  audit: ['audit_log'],
  identity: ['users', 'roles', 'user_roles', 'user_scopes', 'role_permissions', 'approval_limits', 'delegations', 'revoked_tokens'],
  catalog: ['divisions', 'cost_codes', 'cost_centers', 'projects', 'division_cost_codes', 'division_groups', 'currencies', 'main_items', 'main_item_moves'],
  workflow: ['workflows', 'approvals'],
  platform: ['announcements', 'notice_mails', 'feedback', 'feedback_events', 'feedback_images', 'roadmap_marks', 'roadmap_file'],
  budget: ['budget_plans', 'budget_lines', 'budget_ledger', 'budget_adjustments', 'budget_applications', 'budget_plan_versions', 'budget_signed_files',
    'budget_cycles', 'budget_actual_batches', 'budget_actuals', 'budget_forecasts', 'budget_forecast_lines', 'budget_payments', 'budget_references',
    'budget_assignments', 'budget_attachments',
    'budget_packages', 'budget_package_decisions', 'budget_number_changes'],
  suppliers: ['supplier_groups', 'suppliers', 'supplier_divisions', 'supplier_evaluations', 'evaluation_raters', 'evaluation_criteria',
    'supplier_list_cycles', 'supplier_list_packages', 'supplier_list_votes', 'supplier_list_submissions', 'supplier_list_items'],
  review: ['review_counters', 'review_cases', 'review_parts', 'review_files', 'review_templates', 'review_decisions',
    'review_messages', 'review_mail_outbox', 'review_mail_inbound', 'review_mail_settings',
    'review_edit_sessions', 'review_rules',
    'review_outcomes', 'review_rule_dismissed', 'review_negotiations', 'review_notifications', 'review_exports', 'review_settings'],
  purchasing: ['purchase_settings', 'purchase_requests'],
  contracts: ['contract_records', 'contract_milestones', 'contract_reminders', 'contract_scans', 'contract_annual_reviews', 'contract_corrections'],
};
const BUSINESS = ['budget', 'suppliers', 'review', 'contracts', 'purchasing'];
// Script vận hành chạy ngoài ứng dụng, được ghi thẳng để nạp dữ liệu ban đầu.
const SCRIPTS = ['src/create-super-admin.js', 'src/create-users.js', 'src/seed.js', 'src/migrate.js'];

const migrations = fs.readdirSync(path.join(root, 'migrations')).sort().map((f) => read(`migrations/${f}`)).join('\n');
const tables = [...migrations.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]);
const views = [...migrations.matchAll(/CREATE VIEW (public_\w+)/g)].map((m) => m[1]);
// Chỉ xét câu SQL: từ khóa viết hoa đứng trước tên bảng hoặc view.
const sqlNames = (f) => [...read(f).matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(\w+)/g)].map((m) => m[1])
  .filter((t) => tables.includes(t) || views.includes(t));

test('mỗi bảng thuộc đúng một module', () => {
  const owned = Object.values(OWNS).flat();
  assert.deepEqual([...tables].sort(), [...owned].sort());
  assert.deepEqual(Object.keys(OWNS).sort(), [...new Set(files.map(moduleOf).filter(Boolean))].sort());
});

test('SQL chỉ đụng bảng của module mình hoặc view công khai', () => {
  const bad = files.filter((f) => !SCRIPTS.includes(f)).flatMap((f) => sqlNames(f)
    .filter((t) => !views.includes(t) && !OWNS[moduleOf(f)]?.includes(t))
    .map((t) => `${f} -> ${t}`));
  assert.deepEqual(bad, []);
});

test('module khác chỉ được require index.js; app.js thêm routes.js', () => {
  const bad = files.filter((f) => !SCRIPTS.includes(f)).flatMap((f) => requiresOf(f)
    .filter((t) => moduleOf(t) && moduleOf(t) !== moduleOf(f))
    .filter((t) => !t.endsWith('/index.js') && !(f === 'src/app.js' && t.endsWith('/routes.js')))
    .map((t) => `${f} -> ${t}`));
  assert.deepEqual(bad, []);
});

test('module nền tảng không phụ thuộc module nghiệp vụ, shared không phụ thuộc module', () => {
  const bad = files.flatMap((f) => requiresOf(f)
    .filter((t) => (moduleOf(f) && !BUSINESS.includes(moduleOf(f)) && BUSINESS.includes(moduleOf(t)))
      || (f.startsWith('src/shared/') && !t.startsWith('src/shared/')))
    .map((t) => `${f} -> ${t}`));
  assert.deepEqual(bad, []);
});

test('module nghiệp vụ không gọi nhau vòng tròn', () => {
  const uses = (m) => new Set(files.filter((f) => moduleOf(f) === m).flatMap(requiresOf).map(moduleOf).filter((x) => x && x !== m));
  for (const a of BUSINESS) for (const b of uses(a)) assert.ok(!uses(b).has(a), `${a} <-> ${b}`);
});

test('không có require vòng tròn', () => {
  const state = {};
  const visit = (f, trail) => {
    if (state[f] === 'done') return;
    assert.notEqual(state[f], 'open', `vòng: ${[...trail, f].join(' -> ')}`);
    state[f] = 'open';
    for (const t of requiresOf(f)) visit(t, [...trail, f]);
    state[f] = 'done';
  };
  for (const f of files) visit(f, []);
});
