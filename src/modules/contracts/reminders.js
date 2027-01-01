// Việc nền: mỗi ngày gom các mốc mới thành một thư và một thông báo cho mỗi người.
const { userProfile, usersWithPermission } = require('../identity/index');
const { queueNotice } = require('../platform/index');
const { notifyInApp } = require('../review/index');
const { config } = require('../../shared/config');
const { tx } = require('../../shared/db');
const { EDIT, VIEW } = require('./access');
const { dueItems } = require('./reminder-rules');
const store = require('./store');

const MAX_LINES = 50;
const todayVN = (now) => new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);
const plain = (v) => String(v || '').normalize('NFC').trim().toLowerCase();

async function idsWith(c, permissions) {
  const ids = new Set();
  for (const p of permissions) (await usersWithPermission(c, p)).forEach((u) => ids.add(u.id));
  return ids;
}

async function send(c, today) {
  const items = dueItems(await store.records(c), await store.milestones(c), today, await store.annualReviews(c));
  if (!items.length) return;
  const coordinators = await idsWith(c, EDIT);
  const viewers = await idsWith(c, VIEW);
  const sides = {
    FAD: new Set([
      ...await idsWith(c, ['review.confirm_contract']),
      ...(await usersWithPermission(c, 'review.finance')).filter((u) => u.roles.includes('FAD_ACCOUNTANT')).map((u) => u.id),
    ]),
    LEGAL: await idsWith(c, ['review.legal']),
  };
  const users = (await c.query('SELECT id, full_name AS "fullName" FROM public_users WHERE active')).rows;
  const inbox = new Map();
  for (const item of items) {
    // Người phụ trách chỉ nhận khi họ tên khớp đúng một tài khoản.
    const owners = users.filter((u) => item.ownerName && plain(u.fullName) === plain(item.ownerName));
    const to = new Set([...coordinators, ...(sides[item.side] || []), ...(owners.length === 1 ? [owners[0].id] : [])]);
    if (!to.size) continue;
    const fresh = await c.query(
      'INSERT INTO contract_reminders (key, record_id) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [item.key, item.recordId],
    );
    if (!fresh.rowCount) continue;
    for (const id of to) inbox.set(id, [...(inbox.get(id) || []), item.text]);
  }
  const link = config.reviewAppUrl ? `\n\nMở màn Theo dõi hợp đồng: ${config.reviewAppUrl.replace(/\/+$/, '')}/contracts` : '';
  for (const [id, lines] of inbox) {
    const user = await userProfile(c, id);
    if (!user?.active) continue;
    const subject = `Nhắc hạn hợp đồng: ${lines.length} mục`;
    const more = lines.length > MAX_LINES ? `\n... và ${lines.length - MAX_LINES} mục khác.` : '';
    const text = lines.slice(0, MAX_LINES).map((l) => `- ${l}`).join('\n') + more;
    if (user.email) await queueNotice(c, { toUser: id, toEmail: user.email, subject, body: text + link, dedupeKey: null });
    if (viewers.has(id)) await notifyInApp(c, id, { title: subject, body: text, link: '/contracts' });
  }
}

let running = false;
let lastDay = '';

async function runReminders(now = new Date()) {
  const today = todayVN(now);
  if (running || lastDay === today) return;
  running = true;
  try {
    await tx((c) => send(c, today));
    lastDay = today;
  } finally {
    running = false;
  }
}

module.exports = { runReminders };
