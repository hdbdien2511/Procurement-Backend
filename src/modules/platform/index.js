// Cổng giao tiếp của module. Module khác chỉ được require file này.
async function announce(c, title, body, userId) {
  await c.query('INSERT INTO announcements (title, body, created_by) VALUES ($1,$2,$3)', [title, body, userId]);
}

module.exports = { announce, ...require('./notices') };
