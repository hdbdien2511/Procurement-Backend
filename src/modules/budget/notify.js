// Người nhận và nội dung thư của luồng ngân sách. Mỗi thư có liên kết mở đúng hồ sơ.
const { roleHolders, userProfile, usersWithPermission } = require('../identity/index');
const { queueNotice } = require('../platform/index');
const { namedOn } = require('../workflow/index');
const { config } = require('../../shared/config');
const { LEVELS } = require('./package-rules');
const { creatorsOf } = require('./repo');

async function mail(c, userIds, { subject, body, path, key, attachment }) {
  const url = `${config.reviewAppUrl.replace(/\/+$/, '')}${path}`;
  for (const id of new Set(userIds)) {
    const user = await userProfile(c, id);
    if (!user?.active || !user.email) continue;
    await queueNotice(c, {
      toUser: id, toEmail: user.email, subject, body: `${body}\n\nMở hồ sơ: ${url}`,
      dedupeKey: key ? `${key}:${id}` : null, attachment,
    });
  }
}

const withPermission = async (c, permission) => (await usersWithPermission(c, permission)).map((u) => u.id);

// Người ghi được quyết định của một cấp.
async function decidersFor(c, level) {
  return (await usersWithPermission(c, 'budget_package.decide'))
    .filter((u) => u.roles.includes(level) || !u.roles.some((r) => LEVELS.includes(r)))
    .map((u) => u.id);
}

// GĐNV, TPNV của các Phòng ban.
async function leadersOf(c, divisions) {
  const set = new Set(divisions);
  return (await usersWithPermission(c, 'budget_plan.assign')).filter((u) => u.divisions.some((d) => set.has(d))).map((u) => u.id);
}

// Người đang phải xử lý phiếu.
async function approversOf(c, plan) {
  const step = plan.flow?.[plan.step_index];
  if (!step) return [];
  const chosen = namedOn(step);
  const holders = await roleHolders(c, step.role, chosen.length ? null : plan.division);
  return holders.filter((id) => !chosen.length || chosen.includes(id));
}

const readPlan = async (c, id) => (await c.query(
  'SELECT id, year, division, status, flow, step_index, created_by, from_cycle FROM budget_plans WHERE id = $1', [id],
)).rows[0];

// Gọi sau mỗi lần phiếu đổi trạng thái hoặc sang bước mới.
async function notifyPlan(c, id, comment = null, sentBack = false) {
  const plan = await readPlan(c, id);
  const label = `ngân sách ${plan.division} năm ${plan.year}`;
  const path = `/plans/${plan.id}`;
  if (plan.status === 'PENDING') {
    await mail(c, await approversOf(c, plan), { subject: `Chờ bạn duyệt ${label}`, body: `Phiếu #${plan.id} đang chờ bạn xử lý.${sentBack ? ` Được trả về từ bước sau, lý do: ${comment}` : ''}`, path });
  } else if (['RETURNED', 'REJECTED'].includes(plan.status)) {
    const verb = plan.status === 'RETURNED' ? 'trả lại' : 'từ chối';
    await mail(c, await creatorsOf(c, plan), { subject: `Đã ${verb} ${label}`, body: `Phiếu #${plan.id} bị ${verb}.${comment ? ` Lý do: ${comment}` : ''}`, path });
  } else if (plan.status === 'APPROVED') {
    await mail(c, [...await creatorsOf(c, plan), ...await withPermission(c, 'budget_package.manage')],
      { subject: `Đã duyệt ${label}`, body: `Phiếu #${plan.id} đã duyệt cấp Khối, chờ lập gói trình.`, path });
  }
}

// FAD chỉnh số: báo người lập và GĐĐH Khối đã duyệt.
async function notifyAdjusted(c, id, note) {
  const plan = await readPlan(c, id);
  const directors = await roleHolders(c, 'GROUP_DIRECTOR', plan.division);
  await mail(c, [...await creatorsOf(c, plan), ...directors], {
    subject: `FAD điều chỉnh ngân sách ${plan.division} năm ${plan.year}`, body: `Lý do: ${note}`, path: `/plans/${plan.id}`,
  });
}

module.exports = { approversOf, decidersFor, leadersOf, mail, notifyAdjusted, notifyPlan, withPermission };
