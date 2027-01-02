/**
 * PO Tracker — Google Sheets backend.
 * Bind this to the existing spreadsheet "PO Tracker Data".
 * Do not create another spreadsheet.
 *
 * Change ACCESS_CODE below to your own code before deploying.
 * The tracker page asks for that code once and keeps it in the browser.
 * It is not stored in the GitHub repo after you change it here.
 */
const ACCESS_CODE = 'CHANGE-ME';

const HEADERS = [
  'ID', 'PO Number', 'Plant', 'Vendor', 'Description', 'Quantity', 'Amount',
  'Date', 'Status', 'Invoice Link', 'Invoice Attachment', 'Notes', 'Created At'
];

const STATUSES = ['Open', 'Ordered', 'Shipped', 'Received', 'Paid', 'Closed'];
const MAX_FILE_BYTES = 1572864;

function doPost(e) {
  var p;
  try { p = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad request' }); }
  return handle(p);
}

function doGet() {
  return out({ ok: true, message: 'PO Tracker backend is running.' });
}

function handle(p) {
  try {
    if (String(p.code || '') !== ACCESS_CODE) return out({ ok: false, error: 'unauthorized' });
    if (p.action === 'list') return out({ ok: true, records: readAll() });
    if (p.action === 'save') return saveRecord(p.record || {});
    if (p.action === 'delete') return deleteRecord(String(p.id || ''));
    if (p.action === 'merge') return mergeRecords(p.records || []);
    if (p.action === 'invoiceGet') return readInvoiceFile(p);
    return out({ ok: false, error: 'unknown action' });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run once from the editor to authorize Sheets and Drive. Does not create a spreadsheet. */
function setup() {
  dataSheet();
  invoiceFolder();
}

function dataSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  for (var i = 0; i < sheets.length; i++) {
    var header = sheets[i].getRange(1, 1, 1, Math.max(sheets[i].getLastColumn(), 1)).getValues()[0];
    if (headerIndex(header, 'PO Number') !== -1 && headerIndex(header, 'ID') !== -1) return sheets[i];
  }
  throw new Error('PO sheet not found');
}

function headerIndex(header, name) {
  var want = String(name).trim().toLowerCase();
  for (var i = 0; i < header.length; i++) {
    if (String(header[i] || '').trim().toLowerCase() === want) return i;
  }
  return -1;
}

function columns(sh) {
  var width = Math.max(sh.getLastColumn(), HEADERS.length);
  var header = sh.getRange(1, 1, 1, width).getValues()[0];
  var map = {};
  HEADERS.forEach(function (name) {
    var idx = headerIndex(header, name);
    if (idx === -1) throw new Error('missing column ' + name);
    map[name] = idx;
  });
  map.width = width;
  return map;
}

function cellText(value) {
  if (value === '' || value === null || value === undefined) return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(value).trim();
}

function plantText(value) {
  var text = cellText(value);
  if (/^\d{1,2}$/.test(text)) return ('000' + text).slice(-3);
  return text;
}

function moneyText(value) {
  if (value === '' || value === null || value === undefined) return '';
  if (typeof value === 'number' && isFinite(value)) return value.toFixed(2);
  var text = String(value).trim();
  if (!text) return '';
  var n = Number(text);
  return isFinite(n) ? n.toFixed(2) : text;
}

function qtyText(value) {
  if (value === '' || value === null || value === undefined) return '';
  if (typeof value === 'number' && isFinite(value)) return String(value);
  return String(value).trim();
}

function sheetSafe(value) {
  var text = String(value == null ? '' : value);
  if (/^[=+\-@\t\r]/.test(text)) return "'" + text;
  return text;
}

function driveId(value) {
  var text = cellText(value);
  var match = /\/d\/([A-Za-z0-9_-]+)/.exec(text) || /^([A-Za-z0-9_-]{10,})$/.exec(text);
  return match ? match[1] : '';
}

function rowToRecord(row, cols) {
  var id = cellText(row[cols['ID']]);
  var poNumber = cellText(row[cols['PO Number']]);
  if (!id && !poNumber) return null;
  var link = cellText(row[cols['Invoice Link']]);
  var attachment = cellText(row[cols['Invoice Attachment']]);
  var invoice = null;
  if (/^https?:\/\//i.test(link)) {
    invoice = { kind: 'url', url: link, name: link };
  } else if (driveId(attachment)) {
    invoice = {
      kind: 'file',
      driveFileId: driveId(attachment),
      name: fileNameFromAttachment(attachment),
      mime: ''
    };
  }
  var created = row[cols['Created At']];
  var createdAt = created instanceof Date ? created.getTime() : Number(created);
  if (!isFinite(createdAt)) createdAt = 0;
  return {
    id: id || poNumber,
    poNumber: poNumber,
    plant: plantText(row[cols['Plant']]),
    vendor: cellText(row[cols['Vendor']]),
    description: cellText(row[cols['Description']]),
    quantity: qtyText(row[cols['Quantity']]),
    amount: moneyText(row[cols['Amount']]),
    date: cellText(row[cols['Date']]),
    status: STATUSES.indexOf(cellText(row[cols['Status']])) !== -1 ? cellText(row[cols['Status']]) : 'Open',
    notes: cellText(row[cols['Notes']]),
    createdAt: createdAt,
    invoice: invoice
  };
}

function fileNameFromAttachment(value) {
  var text = cellText(value);
  if (!text || driveId(text) === text) return 'Invoice file';
  return text;
}

function readAll() {
  var sh = dataSheet();
  var cols = columns(sh);
  var last = sh.getLastRow();
  if (last < 2) return [];
  var values = sh.getRange(2, 1, last - 1, cols.width).getValues();
  var records = [];
  values.forEach(function (row) {
    var record = rowToRecord(row, cols);
    if (record && record.poNumber) records.push(record);
  });
  return records;
}

function findRow(sh, cols, id, poNumber) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var values = sh.getRange(2, 1, last - 1, cols.width).getValues();
  var wantId = String(id || '');
  var wantPo = String(poNumber || '').trim().toLowerCase();
  for (var i = 0; i < values.length; i++) {
    var rowId = cellText(values[i][cols['ID']]);
    var rowPo = cellText(values[i][cols['PO Number']]).toLowerCase();
    if (wantId && rowId === wantId) return i + 2;
    if (wantPo && rowPo === wantPo) return i + 2;
  }
  return 0;
}

function writeRow(sh, cols, rowNumber, record) {
  var row = [];
  for (var c = 0; c < cols.width; c++) row.push('');
  if (rowNumber) {
    row = sh.getRange(rowNumber, 1, 1, cols.width).getValues()[0];
  }
  row[cols['ID']] = sheetSafe(record.id);
  row[cols['PO Number']] = sheetSafe(record.poNumber);
  row[cols['Plant']] = sheetSafe(record.plant);
  row[cols['Vendor']] = sheetSafe(record.vendor);
  row[cols['Description']] = sheetSafe(record.description);
  row[cols['Quantity']] = record.quantity === '' ? '' : record.quantity;
  row[cols['Amount']] = record.amount === '' ? '' : Number(record.amount);
  row[cols['Date']] = sheetSafe(record.date);
  row[cols['Status']] = sheetSafe(record.status);
  row[cols['Notes']] = sheetSafe(record.notes);
  row[cols['Created At']] = record.createdAt || '';
  var invoice = record.invoice;
  if (invoice && invoice.kind === 'url') {
    row[cols['Invoice Link']] = sheetSafe(invoice.url);
    row[cols['Invoice Attachment']] = '';
  } else if (invoice && invoice.kind === 'file') {
    row[cols['Invoice Link']] = '';
    row[cols['Invoice Attachment']] = sheetSafe(invoice.attachment || invoice.driveFileId || '');
  } else {
    row[cols['Invoice Link']] = '';
    row[cols['Invoice Attachment']] = '';
  }
  var target = rowNumber || sh.getLastRow() + 1;
  sh.getRange(target, 1, 1, cols.width).setValues([row]);
}

function cleanRecord(raw) {
  raw = raw || {};
  var id = String(raw.id || '').trim();
  var poNumber = String(raw.poNumber || '').trim();
  if (!id || !/^[A-Za-z0-9_-]{4,80}$/.test(id)) throw new Error('bad id');
  if (!poNumber) throw new Error('bad po');
  var status = String(raw.status || 'Open');
  if (STATUSES.indexOf(status) === -1) throw new Error('bad status');
  return {
    id: id,
    poNumber: poNumber,
    plant: String(raw.plant || '').trim(),
    vendor: String(raw.vendor || '').trim(),
    description: String(raw.description || '').trim(),
    quantity: raw.quantity == null ? '' : String(raw.quantity).trim(),
    amount: raw.amount == null || raw.amount === '' ? '' : String(raw.amount).trim(),
    date: String(raw.date || '').trim(),
    status: status,
    notes: String(raw.notes || '').trim(),
    createdAt: Number(raw.createdAt) || Date.now(),
    invoice: raw.invoice || null
  };
}

function saveRecord(raw) {
  var record = cleanRecord(raw);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = dataSheet();
    var cols = columns(sh);
    var rowNumber = findRow(sh, cols, record.id, '');
    var clash = findRow(sh, cols, '', record.poNumber);
    if (clash && clash !== rowNumber) throw new Error('duplicate po');
    var previous = rowNumber ? rowToRecord(sh.getRange(rowNumber, 1, 1, cols.width).getValues()[0], cols) : null;
    record.invoice = storeInvoice(record.invoice, previous && previous.invoice);
    writeRow(sh, cols, rowNumber, record);
    return out({ ok: true, record: publicRecord(record) });
  } finally {
    lock.releaseLock();
  }
}

function publicRecord(record) {
  var copy = Object.assign({}, record);
  if (copy.invoice && copy.invoice.kind === 'file') {
    copy.invoice = {
      kind: 'file',
      driveFileId: copy.invoice.driveFileId,
      name: copy.invoice.name || 'Invoice file',
      mime: copy.invoice.mime || ''
    };
  }
  return copy;
}

function deleteRecord(id) {
  if (!id) return out({ ok: false, error: 'bad id' });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = dataSheet();
    var cols = columns(sh);
    var rowNumber = findRow(sh, cols, id, '');
    if (!rowNumber) return out({ ok: false, error: 'not found' });
    var current = rowToRecord(sh.getRange(rowNumber, 1, 1, cols.width).getValues()[0], cols);
    if (current && current.invoice && current.invoice.kind === 'file') trashInvoice(current.invoice.driveFileId);
    sh.deleteRow(rowNumber);
    return out({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

/** Add POs the sheet does not already have. Existing rows are left as they are. */
function mergeRecords(records) {
  if (!Array.isArray(records)) return out({ ok: false, error: 'bad request' });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  var added = 0;
  var skipped = 0;
  try {
    var sh = dataSheet();
    var cols = columns(sh);
    var existing = readAll();
    var seen = {};
    existing.forEach(function (row) { seen[row.poNumber.toLowerCase()] = true; });
    records.forEach(function (raw) {
      var record;
      try { record = cleanRecord(raw); } catch (err) { skipped += 1; return; }
      var key = record.poNumber.toLowerCase();
      if (seen[key]) { skipped += 1; return; }
      record.invoice = storeInvoice(record.invoice, null);
      writeRow(sh, cols, 0, record);
      seen[key] = true;
      added += 1;
    });
    return out({ ok: true, added: added, skipped: skipped, records: readAll() });
  } finally {
    lock.releaseLock();
  }
}

function invoiceFolder() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('INVOICE_FOLDER_ID');
  if (id) {
    try {
      var existing = DriveApp.getFolderById(id);
      if (existing && !existing.isTrashed()) return existing;
    } catch (err) {}
  }
  var created = DriveApp.createFolder('PO Tracker Invoices');
  props.setProperty('INVOICE_FOLDER_ID', created.getId());
  return created;
}

function storeInvoice(invoice, previous) {
  if (!invoice) {
    if (previous && previous.kind === 'file') trashInvoice(previous.driveFileId);
    return null;
  }
  if (invoice.kind === 'url') {
    var url = String(invoice.url || '').trim();
    if (!/^https?:\/\//i.test(url) || url.length > 2000) throw new Error('bad invoice link');
    if (previous && previous.kind === 'file') trashInvoice(previous.driveFileId);
    return { kind: 'url', url: url, name: url };
  }
  if (invoice.kind !== 'file') throw new Error('bad invoice');
  if (invoice.dataUrl) {
    var saved = saveInvoiceFile(invoice);
    if (previous && previous.kind === 'file' && previous.driveFileId !== saved.driveFileId) {
      trashInvoice(previous.driveFileId);
    }
    return saved;
  }
  if (invoice.driveFileId) {
    return {
      kind: 'file',
      driveFileId: String(invoice.driveFileId),
      name: String(invoice.name || 'Invoice file').slice(0, 180),
      mime: String(invoice.mime || ''),
      attachment: 'https://drive.google.com/file/d/' + String(invoice.driveFileId) + '/view'
    };
  }
  throw new Error('bad invoice');
}

function saveInvoiceFile(invoice) {
  var raw = String(invoice.dataUrl || '');
  var comma = raw.indexOf(',');
  var b64 = comma >= 0 ? raw.slice(comma + 1) : raw;
  if (!b64) throw new Error('empty invoice');
  var mimeMatch = /^data:(application\/pdf|image\/png|image\/jpeg|image\/gif|image\/webp)[;,]/i.exec(raw);
  var mime = mimeMatch ? mimeMatch[1].toLowerCase() : String(invoice.mime || '');
  if (!/^(application\/pdf|image\/png|image\/jpeg|image\/gif|image\/webp)$/.test(mime)) throw new Error('bad invoice type');
  var bytes = Utilities.base64Decode(b64);
  if (bytes.length > MAX_FILE_BYTES) throw new Error('invoice too large');
  var name = String(invoice.name || 'invoice').replace(/[^\w.\-]+/g, '_').slice(0, 120) || 'invoice';
  var blob = Utilities.newBlob(bytes, mime, name);
  var file = invoiceFolder().createFile(blob);
  return {
    kind: 'file',
    driveFileId: file.getId(),
    name: name,
    mime: mime,
    attachment: file.getUrl()
  };
}

function trashInvoice(fileId) {
  if (!fileId) return;
  try {
    var file = DriveApp.getFileById(fileId);
    var folderId = invoiceFolder().getId();
    var parents = file.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) {
        file.setTrashed(true);
        return;
      }
    }
  } catch (err) {}
}

function readInvoiceFile(p) {
  var id = String(p.driveFileId || '');
  if (!id) return out({ ok: false, error: 'missing invoice' });
  try {
    var file = DriveApp.getFileById(id);
    var folderId = invoiceFolder().getId();
    var allowed = false;
    var parents = file.getParents();
    while (parents.hasNext()) {
      if (parents.next().getId() === folderId) allowed = true;
    }
    if (!allowed) return out({ ok: false, error: 'invoice unavailable' });
    var blob = file.getBlob();
    var mime = blob.getContentType() || 'application/octet-stream';
    return out({
      ok: true,
      name: file.getName(),
      mime: mime,
      dataUrl: 'data:' + mime + ';base64,' + Utilities.base64Encode(blob.getBytes())
    });
  } catch (err) {
    return out({ ok: false, error: 'invoice unavailable' });
  }
}
