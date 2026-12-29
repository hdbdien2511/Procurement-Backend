// Kho tệp: S3 tương thích (RustFS) khi có S3_ENDPOINT, ngược lại thư mục FILE_DIR. Tên đối tượng là UUID.
const { createHash, createHmac } = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const hex = (data) => createHash('sha256').update(data).digest('hex');
const hmac = (key, text) => createHmac('sha256', key).update(text).digest();
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// AWS Signature V4 cho S3, không có query string. Trả về header cần gửi.
function signV4({ method, url, headers = {}, payloadHash, accessKey, secretKey, region, date }) {
  const { host, pathname } = new URL(url);
  const amzDate = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all = { host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  for (const [k, v] of Object.entries(headers)) all[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(all).sort();
  const canonicalPath = pathname.split('/').map((p) => encode(decodeURIComponent(p))).join('/');
  const canonical = [method, canonicalPath, '', ...names.map((n) => `${n}:${all[n]}`), '', names.join(';'), payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  // fetch tự đặt Host.
  delete all.host;
  return {
    ...all,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

const bucket = () => process.env.S3_BUCKET || 'review';

function request(method, objectPath, body, headers) {
  const url = `${process.env.S3_ENDPOINT.replace(/\/$/, '')}/${objectPath}`;
  const signed = signV4({
    method, url, headers, payloadHash: hex(body || ''), date: new Date(), region: process.env.S3_REGION || 'us-east-1',
    accessKey: process.env.S3_ACCESS_KEY || '', secretKey: process.env.S3_SECRET_KEY || '',
  });
  return fetch(url, { method, headers: signed, body, signal: AbortSignal.timeout(60000) });
}

let ready;
function ensureBucket() {
  ready ||= request('PUT', bucket()).then(async (r) => {
    // 409: bucket đã tồn tại.
    if (!r.ok && r.status !== 409) throw new Error(`S3 create bucket: ${r.status} ${await r.text()}`);
  }).catch((e) => { ready = undefined; throw e; });
  return ready;
}

const localPath = (key) => path.resolve(process.env.FILE_DIR || './var/files', key);

function assertKey(key) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key)) throw new Error('Bad object key');
}

async function write(key, data, mime) {
  if (!process.env.S3_ENDPOINT) {
    await fs.mkdir(path.dirname(localPath(key)), { recursive: true });
    await fs.writeFile(localPath(key), data, { flag: 'wx' });
    return;
  }
  await ensureBucket();
  const r = await request('PUT', `${bucket()}/${key}`, data, { 'content-type': mime });
  if (!r.ok) throw new Error(`S3 put: ${r.status} ${await r.text()}`);
}

// Lỗi kho tệp là lỗi hạ tầng (network): nơi nhận thư phải thử lại, không được bỏ qua thư.
async function putObject(key, data, mime) {
  assertKey(key);
  await write(key, data, mime).catch((e) => { throw Object.assign(e, { network: true }); });
}

async function getObject(key) {
  assertKey(key);
  if (!process.env.S3_ENDPOINT) return fs.readFile(localPath(key));
  const r = await request('GET', `${bucket()}/${key}`);
  if (!r.ok) throw new Error(`S3 get: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

module.exports = { getObject, putObject, signV4 };
