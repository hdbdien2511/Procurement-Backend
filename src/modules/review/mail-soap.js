// Dựng và đọc SOAP cho EWS của Exchange 2016. Thuần logic.
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// Bỏ ký tự XML 1.0 không cho phép rồi mã hóa.
const escapeXml = (value) => String(value)
  .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

const unescapeXml = (value) => (value.includes('&')
  ? value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (all, e) => {
    if (e[0] !== '#') return NAMED[e];
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  })
  : value);

const envelope = (body) => '<?xml version="1.0" encoding="utf-8"?>'
  + '<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"'
  + ' xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types"'
  + ' xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages">'
  + '<soap:Header><t:RequestServerVersion Version="Exchange2016"/></soap:Header>'
  + `<soap:Body>${body}</soap:Body></soap:Envelope>`;

const inbox = (mailbox) => '<t:DistinguishedFolderId Id="inbox">'
  + `<t:Mailbox><t:EmailAddress>${escapeXml(mailbox)}</t:EmailAddress></t:Mailbox></t:DistinguishedFolderId>`;

const getFolder = (mailbox) => envelope('<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape>'
  + `<m:FolderIds>${inbox(mailbox)}</m:FolderIds></m:GetFolder>`);

const syncFolderItems = (mailbox, syncState, max) => envelope('<m:SyncFolderItems>'
  + '<m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'
  + '<t:FieldURI FieldURI="item:Subject"/><t:FieldURI FieldURI="item:Size"/></t:AdditionalProperties></m:ItemShape>'
  + `<m:SyncFolderId>${inbox(mailbox)}</m:SyncFolderId>`
  + (syncState ? `<m:SyncState>${escapeXml(syncState)}</m:SyncState>` : '')
  + `<m:MaxChangesReturned>${Number(max)}</m:MaxChangesReturned></m:SyncFolderItems>`);

const getItem = (id) => envelope('<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'
  + '<t:IncludeMimeContent>true</t:IncludeMimeContent></m:ItemShape>'
  + `<m:ItemIds><t:ItemId Id="${escapeXml(id)}"/></m:ItemIds></m:GetItem>`);

const sendMime = (mime) => envelope('<m:CreateItem MessageDisposition="SendOnly"><m:Items><t:Message>'
  + `<t:MimeContent CharacterSet="UTF-8">${mime.toString('base64')}</t:MimeContent>`
  + '</t:Message></m:Items></m:CreateItem>');

const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<\/[^>]*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|</g;

// Bộ đọc XML tối thiểu: tên bỏ tiền tố namespace, không nhận DOCTYPE.
function parseXml(xml) {
  const root = { name: '', attrs: {}, children: [], text: '' };
  const stack = [root];
  for (const m of String(xml).matchAll(TOKEN)) {
    const [token, cdata, tag, rawAttrs, selfClosing, chars] = m;
    const top = stack[stack.length - 1];
    if (cdata !== undefined) top.text += cdata;
    else if (chars !== undefined) top.text += unescapeXml(chars);
    else if (tag) {
      const attrs = {};
      for (const a of rawAttrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unescapeXml(a[2] ?? a[3]);
      const node = { name: tag.split(':').pop(), attrs, children: [], text: '' };
      top.children.push(node);
      if (!selfClosing) stack.push(node);
    } else if (token.startsWith('</')) {
      if (stack.length === 1) throw new Error('XML không hợp lệ.');
      stack.pop();
    } else if (token === '<') throw new Error('XML không hợp lệ.');
  }
  if (stack.length !== 1 || !root.children.length) throw new Error('XML không hợp lệ.');
  return root;
}

function find(node, name) {
  for (const child of node.children) {
    const found = child.name === name ? child : find(child, name);
    if (found) return found;
  }
  return null;
}

const textOf = (node, name) => find(node, name)?.text || '';

// Trả về {doc, error}: error là mã lỗi EWS, hoặc null.
function readResponse(xml) {
  const doc = parseXml(xml);
  const fault = find(doc, 'Fault');
  if (fault) return { doc, error: textOf(fault, 'ResponseCode') || textOf(fault, 'faultstring') || 'SoapFault' };
  const code = find(doc, 'ResponseCode');
  if (!code) return { doc, error: 'InvalidResponse' };
  return { doc, error: code.text === 'NoError' ? null : code.text };
}

function readChanges(doc) {
  const items = (find(doc, 'Changes')?.children || [])
    .filter((change) => change.name === 'Create')
    .map((change) => change.children[0])
    .filter(Boolean)
    .map((item) => ({
      id: find(item, 'ItemId')?.attrs.Id,
      size: Number(textOf(item, 'Size')) || 0,
      subject: textOf(item, 'Subject').slice(0, 200),
      from: '',
    }))
    .filter((item) => item.id);
  return { syncState: textOf(doc, 'SyncState'), last: textOf(doc, 'IncludesLastItemInRange') !== 'false', items };
}

const readMime = (doc) => {
  const node = find(doc, 'MimeContent');
  return node ? Buffer.from(node.text, 'base64') : null;
};

module.exports = {
  escapeXml, getFolder, getItem, parseXml, readChanges, readMime, readResponse, sendMime, syncFolderItems,
};
