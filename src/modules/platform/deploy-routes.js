// Triển khai phiên bản: app chỉ ghi yêu cầu vào thư mục dùng chung; trình chạy trên VM
// (Procurement-Infra/scripts/deploy-agent.py) kiểm tra rồi mới thực hiện. API không có quyền Docker.
const fs = require('fs/promises');
const path = require('path');
const { Router } = require('express');
const { z } = require('zod');
const { audit } = require('../audit/index');
const { authenticate, checkPassword, requirePermission } = require('../identity/index');
const { pool } = require('../../shared/db');
const { h, HttpError } = require('../../shared/http');

const dir = () => process.env.DEPLOY_STATE_DIR;
const failures = new Map();

async function readJson(name) {
  try {
    return JSON.parse(await fs.readFile(path.join(dir(), name), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// Nhập lại mật khẩu trước khi triển khai: phiên bị lấy cắp chưa đủ để đổi mã đang chạy.
async function confirmPassword(userId, password) {
  const f = failures.get(userId);
  if (f && f.count >= 5 && f.until > Date.now()) throw new HttpError(429, 'LOCKED', 'Nhập sai quá nhiều lần. Thử lại sau 15 phút.');
  if (await checkPassword(pool, userId, password || '')) {
    failures.delete(userId);
    return;
  }
  failures.set(userId, { count: f && f.until > Date.now() ? f.count + 1 : 1, until: Date.now() + 15 * 60000 });
  await audit(pool, userId, 'DEPLOY_PASSWORD_FAILED', 'deploy', null, null, null);
  throw new HttpError(403, 'BAD_PASSWORD', 'Mật khẩu không đúng.');
}

const deployRouter = Router();
deployRouter.use(authenticate, requirePermission('system.deploy'));

deployRouter.get(
  '/',
  h(async (_req, res) => {
    if (!dir()) return res.json({ configured: false });
    const [state, request] = await Promise.all([readJson('state.json'), readJson('request.json')]);
    res.json({ configured: Boolean(state), pending: request, ...state });
  }),
);

deployRouter.post(
  '/',
  h(async (req, res) => {
    const b = z
      .object({
        action: z.enum(['check', 'deploy', 'auto']),
        version: z.string().max(40).nullish(),
        enabled: z.boolean().nullish(),
        password: z.string().max(72).nullish(),
      })
      .parse(req.body);
    const state = dir() && (await readJson('state.json'));
    if (!state) throw new HttpError(503, 'AGENT_OFF', 'Máy chủ chưa cài trình triển khai.');
    if (b.action !== 'check') await confirmPassword(req.user.id, b.password);
    if (b.action === 'deploy' && !state.releases.some((r) => r.version === b.version)) {
      throw new HttpError(400, 'BAD_VERSION', 'Phiên bản không có trong danh sách.');
    }
    if (b.action === 'auto' && state.env === 'prod') throw new HttpError(403, 'PROD_MANUAL', 'Môi trường Prod chỉ cập nhật thủ công.');
    if (state.history[0]?.status === 'RUNNING') throw new HttpError(409, 'BUSY', 'Đang triển khai, đợi xong rồi thao tác.');
    const request = { action: b.action, version: b.version, enabled: b.enabled, requestedBy: req.user.username || req.user.fullName };
    try {
      // wx: không ghi đè yêu cầu đang chờ.
      await fs.writeFile(path.join(dir(), 'request.json'), JSON.stringify(request), { flag: 'wx' });
    } catch (e) {
      if (e.code === 'EEXIST') throw new HttpError(409, 'BUSY', 'Đang có yêu cầu chờ xử lý.');
      throw e;
    }
    await audit(pool, req.user.id, `DEPLOY_${b.action.toUpperCase()}`, 'deploy', b.version || null, null, request);
    res.status(202).json({ ok: true });
  }),
);

module.exports = { deployRouter };
