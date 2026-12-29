// Quét mã độc qua clamd (INSTREAM). Không cấu hình CLAMAV_HOST thì trả NOT_SCANNED.
const net = require('net');

const CHUNK = 64 * 1024;

function instream(data, host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const reply = [];
    socket.setTimeout(30000, () => socket.destroy(new Error('clamd timeout')));
    socket.on('error', reject);
    socket.on('data', (d) => reply.push(d));
    socket.on('close', () => resolve(Buffer.concat(reply).toString().replace(/\0/g, '').trim()));
    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      for (let i = 0; i < data.length; i += CHUNK) {
        const part = data.subarray(i, i + CHUNK);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(part.length);
        socket.write(size);
        socket.write(part);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

// CLEAN | INFECTED | NOT_SCANNED. Lỗi máy quét thì ném lỗi, nơi gọi phải từ chối tệp.
async function scanBuffer(data) {
  const host = process.env.CLAMAV_HOST;
  if (!host) return 'NOT_SCANNED';
  const reply = await instream(data, host, Number(process.env.CLAMAV_PORT || 3310));
  if (reply.endsWith('FOUND')) return 'INFECTED';
  if (reply.endsWith('OK')) return 'CLEAN';
  throw new Error(`clamd: ${reply || 'không có phản hồi'}`);
}

module.exports = { scanBuffer };
