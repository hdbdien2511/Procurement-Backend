// Chặn dò mật khẩu ở tầng ứng dụng, bổ sung cho khóa tài khoản và limit_req của Nginx.
// Chỉ lần đăng nhập thất bại mới bị tính. Bộ đếm nằm trong bộ nhớ của một tiến trình, khởi động lại là mất.
const { BlockList, isIP } = require('net');

const PRIVATE = new BlockList();
PRIVATE.addSubnet('127.0.0.0', 8);
PRIVATE.addSubnet('10.0.0.0', 8);
PRIVATE.addSubnet('172.16.0.0', 12);
PRIVATE.addSubnet('192.168.0.0', 16);
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

// Backend đứng sau Nginx nên địa chỉ kết nối là của proxy. Nginx luôn ghi đè X-Real-IP, còn X-Forwarded-For
// giữ cả phần client tự gửi nên không dùng. Chỉ tin X-Real-IP khi kết nối đến từ mạng nội bộ.
function clientIp(req) {
  const peer = req.socket?.remoteAddress || '';
  const real = req.headers?.['x-real-ip'];
  const viaProxy = isIP(peer) && PRIVATE.check(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4');
  return viaProxy && isIP(real) ? real : peer;
}

// perIp để cao vì nhiều người trong công ty có thể ra cùng một địa chỉ NAT.
function createLoginLimiter({ windowMs, perUser, perIp, maxKeys = 10000, now = Date.now }) {
  const hits = new Map();

  function entry(key) {
    let e = hits.get(key);
    if (e && e.resetAt > now()) return e;
    hits.delete(key);
    if (hits.size >= maxKeys) {
      for (const [k, v] of hits) if (v.resetAt <= now()) hits.delete(k);
      // Vẫn đầy thì bỏ khóa cũ nhất để bộ nhớ không tăng mãi.
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value);
    }
    e = { count: 0, resetAt: now() + windowMs };
    hits.set(key, e);
    return e;
  }

  // Giữ chỗ trước khi kiểm tra mật khẩu để các request gửi song song không lọt.
  function attempt(ip, username) {
    const userKey = `u ${ip} ${username.toLowerCase()}`;
    const ipEntry = entry(`ip ${ip}`);
    const userEntry = entry(userKey);
    const full = [userEntry.count >= perUser && userEntry, ipEntry.count >= perIp && ipEntry].filter(Boolean);
    if (full.length) {
      return { retryAfter: Math.ceil((Math.max(...full.map((e) => e.resetAt)) - now()) / 1000) };
    }
    ipEntry.count += 1;
    userEntry.count += 1;
    return {
      retryAfter: 0,
      success() {
        ipEntry.count -= 1;
        hits.delete(userKey);
      },
    };
  }

  return { attempt };
}

module.exports = { clientIp, createLoginLimiter };
