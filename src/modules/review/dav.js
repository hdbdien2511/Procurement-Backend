// WebDAV tối thiểu để Word, Excel mở và lưu tệp: /api/dav/<mã liên kết>/<tên tệp>.
// Word không gửi được header đăng nhập của ứng dụng nên mã liên kết nằm trong đường dẫn; không ghi đường dẫn vào log.
const express = require('express');
const { HttpError, clientError } = require('../../shared/http');
const { MAX_FILE_BYTES, TYPES, extensionOf } = require('../../shared/file-policy');
const sessions = require('./word-sessions');

const METHODS = 'OPTIONS, GET, HEAD, PUT, PROPFIND, PROPPATCH, LOCK, UNLOCK';
// Đọc nguyên nội dung PUT, chỉ sau khi đã kiểm liên kết.
const readBody = (req, res) => new Promise((resolve, reject) => {
  express.raw({ type: () => true, limit: MAX_FILE_BYTES + 1024 })(req, res, (e) => (e ? reject(e) : resolve()));
});

const xml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function send(res, status, content) {
  res.status(status).set('Content-Type', 'application/xml; charset=utf-8').end(`<?xml version="1.0" encoding="utf-8"?>\n${content}`);
}

const activeLock = (token, seconds) => `<D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>0</D:depth><D:timeout>Second-${seconds}</D:timeout><D:locktoken><D:href>${xml(token)}</D:href></D:locktoken></D:activelock>`;

const SUPPORTED_LOCK = '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>';

function entry(href, name, file) {
  const props = file
    ? `<D:resourcetype/><D:getcontentlength>${file.size}</D:getcontentlength><D:getcontenttype>${xml(file.mime)}</D:getcontenttype><D:getetag>"${file.sha256}"</D:getetag><D:getlastmodified>${new Date(file.createdAt).toUTCString()}</D:getlastmodified><D:creationdate>${new Date(file.createdAt).toISOString()}</D:creationdate>${SUPPORTED_LOCK}`
    : '<D:resourcetype><D:collection/></D:resourcetype>';
  return `<D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop><D:displayname>${xml(name)}</D:displayname>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function fileHeaders(res, file) {
  res.set({
    'Content-Type': TYPES[extensionOf(file.name)].mime,
    ETag: `"${file.sha256}"`,
    'Last-Modified': new Date(file.createdAt).toUTCString(),
    'Cache-Control': 'no-store',
  });
}

async function handle(req, res) {
  const method = req.method;
  if (method === 'OPTIONS') {
    res.set({ DAV: '1, 2', Allow: METHODS, 'MS-Author-Via': 'DAV' }).status(200).end();
    return;
  }
  const [token, name, ...rest] = req.path.split('/').filter(Boolean);
  if (!token || rest.length) throw new HttpError(404, 'NOT_FOUND', 'Không tìm thấy.');
  const state = await sessions.open(token);
  const fileName = state.source.name;
  const folder = `${req.baseUrl}/${token}/`;
  const href = folder + encodeURIComponent(fileName);

  if (name && decodeURIComponent(name) !== fileName) {
    // Word chỉ được đụng đúng tệp của liên kết.
    res.status(['GET', 'HEAD', 'PROPFIND'].includes(method) ? 404 : 403).end();
    return;
  }
  if (method === 'PROPFIND') {
    const file = entry(href, fileName, state.current);
    const list = name ? file : entry(folder, token.slice(0, 8), null) + (req.headers.depth === '0' ? '' : file);
    send(res, 207, `<D:multistatus xmlns:D="DAV:">${list}</D:multistatus>`);
    return;
  }
  if (!name) {
    res.status(method === 'HEAD' || method === 'GET' ? 200 : 403).end();
    return;
  }
  if (method === 'HEAD' || method === 'GET') {
    fileHeaders(res, state.current);
    if (method === 'HEAD') res.set('Content-Length', String(state.current.size)).end();
    else res.end(await sessions.read(state.current));
    return;
  }
  if (method === 'LOCK') {
    // Gia hạn khóa được gửi kèm header If.
    const { token: lockToken, seconds } = await sessions.lock(state, Boolean(req.headers.if));
    res.set('Lock-Token', `<${lockToken}>`);
    send(res, 200, `<D:prop xmlns:D="DAV:"><D:lockdiscovery>${activeLock(lockToken, seconds)}</D:lockdiscovery></D:prop>`);
    return;
  }
  if (method === 'UNLOCK') {
    await sessions.unlock(state, String(req.headers['lock-token'] || '').replace(/^<|>$/g, ''));
    res.status(204).end();
    return;
  }
  if (method === 'PROPPATCH') {
    send(res, 207, `<D:multistatus xmlns:D="DAV:"><D:response><D:href>${xml(href)}</D:href><D:propstat><D:prop/><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>`);
    return;
  }
  if (method === 'PUT') {
    if (!state.writable) throw new HttpError(403, 'FORBIDDEN', 'Tệp chỉ đọc.');
    await readBody(req, res);
    const saved = await sessions.save(state, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
    res.set('ETag', `"${saved.sha256}"`).status(204).end();
    return;
  }
  res.status(403).end();
}

const davRouter = express.Router();
davRouter.use((req, res) => {
  handle(req, res).catch((e) => {
    const status = e.status || clientError(e)?.status || 500;
    if (status >= 500) console.error('WebDAV', req.method, e);
    else if (e.code && !e.status) console.warn('WebDAV bad input', req.method, e.code, e.message);
    res.status(status).end();
  });
});

module.exports = { davRouter };
