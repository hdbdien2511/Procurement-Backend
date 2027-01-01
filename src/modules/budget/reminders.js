// Việc nền: nhắc hạn của các kỳ đang mở. Mỗi người nhận tối đa một thư một ngày cho một hồ sơ.
const { tx } = require('../../shared/db');
const { approversOf, decidersFor, leadersOf, mail } = require('./notify');
const { deadlineKey, dueParts, localDate, shouldRemind } = require('./reminder-rules');
const { assignmentsOf, creatorsOf } = require('./repo');

const vn = (d) => d.split('-').reverse().join('/');

let running = false;
let lastDay = '';

async function runReminders(now = new Date()) {
  const today = localDate(now);
  if (running || lastDay === today) return;
  running = true;
  try {
    await tx(async (c) => {
      const cycles = (await c.query("SELECT year, deadlines FROM budget_cycles WHERE status = 'OPEN'")).rows;
      for (const { year, deadlines } of cycles) {
        const plans = (await c.query(
          `SELECT id, year, division, status, flow, step_index, created_by, from_cycle FROM budget_plans
           WHERE year = $1 AND status IN ('DRAFT','RETURNED','PENDING') AND NOT fad_draft`, [year],
        )).rows;
        for (const plan of plans) {
          // Hạn riêng của người được ủy quyền, độc lập với hạn chung của kỳ.
          if (plan.status !== 'PENDING') {
            for (const due of dueParts(await assignmentsOf(c, plan.id), today)) {
              const text = {
                subject: `Nhắc hạn ${vn(due.dueAt)}: phần được giao, ngân sách ${plan.division} năm ${year}`,
                body: `Phiếu #${plan.id}, phần chưa nộp: ${due.parts.join(', ')}. Hạn ${vn(due.dueAt)}.`,
                path: `/plans/${plan.id}`,
              };
              await mail(c, [due.userId], { ...text, key: `remind:part:${plan.id}:${today}` });
              // Quá hạn thì báo cả người giao việc.
              if (due.overdue) {
                const leaders = (await leadersOf(c, [plan.division])).filter((id) => id !== due.userId);
                await mail(c, leaders, { ...text, subject: `Quá hạn phần được giao: ngân sách ${plan.division} năm ${year}`, key: `remind:partlate:${plan.id}:${due.userId}:${today}` });
              }
            }
          }
          const deadline = deadlines[deadlineKey({ ...plan, stepIndex: plan.step_index })];
          if (!shouldRemind(deadline, today)) continue;
          const to = plan.status === 'PENDING'
            ? await approversOf(c, plan)
            : [...await leadersOf(c, [plan.division]), ...await creatorsOf(c, plan)];
          await mail(c, to, {
            subject: `Nhắc hạn ${vn(deadline)}: ngân sách ${plan.division} năm ${year}`,
            body: `Phiếu #${plan.id} chưa xong bước đang chờ. Hạn ${vn(deadline)}.`,
            path: `/plans/${plan.id}`, key: `remind:plan:${plan.id}:${today}`,
          });
        }
        const pack = (await c.query("SELECT id, version, level FROM budget_packages WHERE year = $1 AND status = 'PENDING'", [year])).rows[0];
        if (pack && shouldRemind(deadlines.seniorApproval, today)) {
          await mail(c, await decidersFor(c, pack.level), {
            subject: `Nhắc hạn ${vn(deadlines.seniorApproval)}: gói ngân sách năm ${year}`,
            body: `Gói v${pack.version} chưa ghi nhận đủ phê duyệt cấp cao.`,
            path: '/consolidation', key: `remind:package:${pack.id}:${today}`,
          });
        }
      }
    });
    lastDay = today;
  } finally {
    running = false;
  }
}

module.exports = { runReminders };
