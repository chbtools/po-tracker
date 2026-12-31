/* PO Tracker. Records stay in localStorage under po-tracker.v1.
   Numbers like 023-0001 are sequenced per plant. Any other format is ignored by the counter.
   Each PO may keep one invoice: a PDF/image up to 1.5 MB, or an http(s) link. */
(function () {
  var STORAGE_KEY = 'po-tracker.v1';
  var PLANTS = ['023', '291', '070'];
  var STATUSES = ['Open', 'Ordered', 'Shipped', 'Received', 'Paid', 'Closed'];
  var MAX_INVOICE_BYTES = 1572864;
  var MAX_DATA_URL_CHARS = 2200000;

  var SEED = [
    {
      id: 'seed-291111126RJ',
      poNumber: '291111126RJ',
      plant: '291',
      date: '2026-11-24',
      vendor: 'DeSauw (Simpson Strong-Tie)',
      description: '',
      quantity: '',
      amount: '',
      status: 'Shipped',
      notes: 'Packing slip emailed Nov 24, 2026. Receipt and payment status unknown. SO 39558 / Inv 7405.',
      createdAt: 1
    },
    {
      id: 'seed-291101926RJ',
      poNumber: '291101926RJ',
      plant: '291',
      date: '2026-11-24',
      vendor: 'DeSauw (Simpson Strong-Tie)',
      description: '',
      quantity: '',
      amount: '',
      status: 'Shipped',
      notes: 'Packing slip emailed Nov 24, 2026. Receipt and payment status unknown. SO 39347 / Inv 7206.',
      createdAt: 2
    }
  ];

  var pos = [];
  var sortKey = 'date';
  var sortDir = 'desc';
  var statusFilter = '';
  var vendorFilter = '';
  var query = '';
  var editingId = null;
  var poNumberAuto = true;
  var draftInvoice = null;
  var invoiceBusy = false;

  var searchInput = document.getElementById('search');
  var statusFilterSelect = document.getElementById('status-filter');
  var vendorSelect = document.getElementById('vendor-filter');
  var countEl = document.getElementById('count');
  var messageEl = document.getElementById('message');
  var emptyEl = document.getElementById('empty');
  var tbody = document.getElementById('po-rows');
  var table = document.getElementById('po-table');
  var dialog = document.getElementById('po-dialog');
  var form = document.getElementById('po-form');
  var dialogTitle = document.getElementById('dialog-title');
  var poNumberInput = document.getElementById('po-number');
  var plantSelect = document.getElementById('po-plant');
  var dateInput = document.getElementById('po-date');
  var vendorInput = document.getElementById('po-vendor');
  var descriptionInput = document.getElementById('po-description');
  var quantityInput = document.getElementById('po-quantity');
  var amountInput = document.getElementById('po-amount');
  var statusInput = document.getElementById('po-status');
  var notesInput = document.getElementById('po-notes');
  var hint = document.getElementById('po-number-hint');
  var errorEl = document.getElementById('form-error');
  var invoiceCurrent = document.getElementById('invoice-current');
  var invoiceFileInput = document.getElementById('invoice-file');
  var invoiceUrlInput = document.getElementById('invoice-url');
  var invoiceError = document.getElementById('invoice-error');
  var invoiceRemoveButton = document.getElementById('invoice-remove');
  var moneyFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'po-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function todayISO() {
    var now = new Date();
    var month = String(now.getMonth() + 1).padStart(2, '0');
    var day = String(now.getDate()).padStart(2, '0');
    return now.getFullYear() + '-' + month + '-' + day;
  }

  function asText(value) {
    if (value == null) return '';
    return String(value).trim();
  }

  function normalizeRecord(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    var status = STATUSES.indexOf(src.status) !== -1 ? src.status : 'Open';
    return {
      id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : uid(),
      poNumber: asText(src.poNumber),
      plant: asText(src.plant),
      date: asText(src.date),
      vendor: asText(src.vendor),
      description: asText(src.description),
      quantity: asText(src.quantity),
      amount: asText(src.amount),
      status: status,
      notes: src.notes == null ? '' : String(src.notes).trim(),
      invoice: normalizeInvoice(src.invoice),
      createdAt: Number.isFinite(Number(src.createdAt)) ? Number(src.createdAt) : Date.now()
    };
  }

  function normalizeInvoice(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var kind = raw.kind || raw.type;
    if (kind === 'url') {
      var parsed = parseInvoiceUrl(raw.url);
      return parsed.invoice || null;
    }
    if (kind !== 'file') return null;
    var name = asText(raw.name).slice(0, 180) || 'invoice';
    var driveFileId = asText(raw.driveFileId);
    var dataUrl = typeof raw.dataUrl === 'string' ? raw.dataUrl : '';
    if (dataUrl) {
      if (dataUrl.length > MAX_DATA_URL_CHARS) return null;
      var mimeMatch = /^data:(application\/pdf|image\/png|image\/jpeg|image\/gif|image\/webp)(;|,)/i.exec(dataUrl);
      if (!mimeMatch) return null;
      return {
        kind: 'file',
        name: name,
        mime: mimeMatch[1].toLowerCase(),
        dataUrl: dataUrl,
        driveFileId: driveFileId
      };
    }
    if (!driveFileId) return null;
    return {
      kind: 'file',
      name: name,
      mime: asText(raw.mime),
      driveFileId: driveFileId
    };
  }

  function parseInvoiceUrl(raw) {
    var text = String(raw || '').trim();
    if (!text) return { invoice: null };
    if (text.length > 2000) return { error: 'That link is too long.' };
    var url;
    try {
      url = new URL(text);
    } catch (err) {
      return { error: 'Enter a full link, starting with https://.' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { error: 'Use an http or https link.' };
    }
    return { invoice: { kind: 'url', url: url.href, name: url.href } };
  }

  function mimeFromName(name) {
    var ext = String(name || '').split('.').pop().toLowerCase();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'webp') return 'image/webp';
    return '';
  }

  function readAsDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('Could not read that file.')); };
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.readAsDataURL(blob);
    });
  }

  function fileToInvoice(file) {
    var mime = file.type || mimeFromName(file.name);
    var isPdf = mime === 'application/pdf';
    var isImage = /^image\/(png|jpeg|gif|webp)$/.test(mime);
    if (!isPdf && !isImage) {
      return Promise.reject(new Error('Use a PDF or an image (PNG, JPG, GIF, or WEBP).'));
    }
    if (isPdf || file.size <= MAX_INVOICE_BYTES) {
      if (file.size > MAX_INVOICE_BYTES) {
        return Promise.reject(new Error('That PDF is over 1.5 MB. Use a smaller file or paste a link.'));
      }
      return readAsDataUrl(file).then(function (dataUrl) {
        var comma = dataUrl.indexOf(',');
        var payload = comma === -1 ? '' : dataUrl.slice(comma + 1);
        var normalized = 'data:' + mime + ';base64,' + payload;
        if (normalized.length > MAX_DATA_URL_CHARS) {
          throw new Error('That file is over 1.5 MB. Use a smaller file or paste a link.');
        }
        return {
          kind: 'file',
          name: file.name || (isPdf ? 'invoice.pdf' : 'invoice'),
          mime: mime,
          dataUrl: normalized
        };
      });
    }
    return compressImage(file);
  }

  function compressImage(file) {
    return new Promise(function (resolve, reject) {
      var objectUrl = URL.createObjectURL(file);
      var image = new Image();
      image.onload = function () {
        URL.revokeObjectURL(objectUrl);
        var steps = [
          { edge: 1600, quality: 0.82 },
          { edge: 1280, quality: 0.72 },
          { edge: 1024, quality: 0.6 },
          { edge: 800, quality: 0.5 }
        ];
        var attempt = 0;
        function tryNext() {
          if (attempt >= steps.length) {
            reject(new Error('That image is still over 1.5 MB after reducing it. Use a smaller file or paste a link.'));
            return;
          }
          var step = steps[attempt];
          attempt += 1;
          var longest = Math.max(image.width, image.height) || 1;
          var scale = Math.min(1, step.edge / longest);
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          var context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(function (blob) {
            if (!blob) {
              reject(new Error('Could not read that image.'));
              return;
            }
            if (blob.size > MAX_INVOICE_BYTES) {
              tryNext();
              return;
            }
            readAsDataUrl(blob).then(function (dataUrl) {
              var baseName = String(file.name || 'invoice').replace(/\.[^.]+$/, '') || 'invoice';
              resolve({
                kind: 'file',
                name: baseName + '.jpg',
                mime: 'image/jpeg',
                dataUrl: dataUrl
              });
            }, reject);
          }, 'image/jpeg', step.quality);
        }
        tryNext();
      };
      image.onerror = function () {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Could not read that image. Use PNG, JPG, GIF, or WEBP.'));
      };
      image.src = objectUrl;
    });
  }

  function invoiceShort(invoice) {
    if (!invoice) return '';
    if (invoice.kind === 'url') {
      try { return new URL(invoice.url).host; } catch (err) { return 'Link'; }
    }
    return invoice.name || 'Invoice file';
  }

  function dataUrlToBlob(dataUrl) {
    var parts = String(dataUrl).split(',');
    var mime = ((parts[0].match(/data:([^;,]+)/) || [])[1]) || 'application/octet-stream';
    var binary = atob(parts[1] || '');
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function viewInvoice(invoice) {
    if (!invoice) return;
    if (invoice.kind === 'url') {
      window.open(invoice.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (!invoice.dataUrl && invoice.driveFileId) {
      fetchInvoiceFile(invoice.driveFileId).then(function (loaded) {
        if (!loaded) {
          window.alert('Could not open that invoice from Drive.');
          return;
        }
        invoice.dataUrl = loaded.dataUrl;
        invoice.mime = loaded.mime || invoice.mime;
        viewInvoice(invoice);
      });
      return;
    }
    if (!invoice.dataUrl) {
      window.alert('That invoice file is not available.');
      return;
    }
    var blob = dataUrlToBlob(invoice.dataUrl);
    var objectUrl = URL.createObjectURL(blob);
    window.open(objectUrl, '_blank', 'noopener');
    setTimeout(function () { URL.revokeObjectURL(objectUrl); }, 60000);
  }

  function renderInvoicePreview() {
    invoiceCurrent.replaceChildren();
    if (!draftInvoice) {
      var none = document.createElement('p');
      none.className = 'invoice-none';
      none.textContent = 'No invoice attached.';
      invoiceCurrent.appendChild(none);
      invoiceRemoveButton.hidden = true;
      return;
    }
    invoiceRemoveButton.hidden = false;
    var name = document.createElement('p');
    name.className = 'invoice-name';
    name.textContent = draftInvoice.kind === 'url' ? draftInvoice.url : (draftInvoice.name || 'Invoice file');
    invoiceCurrent.appendChild(name);
    if (draftInvoice.kind === 'file' && draftInvoice.dataUrl && /^image\//.test(draftInvoice.mime)) {
      var img = document.createElement('img');
      img.className = 'invoice-thumb';
      img.alt = 'Invoice preview';
      img.src = draftInvoice.dataUrl;
      invoiceCurrent.appendChild(img);
    } else if (draftInvoice.kind === 'file') {
      var kind = document.createElement('p');
      kind.className = 'hint';
      kind.textContent = 'PDF attached.';
      invoiceCurrent.appendChild(kind);
    }
    var view = document.createElement('button');
    view.type = 'button';
    view.className = 'btn';
    view.textContent = draftInvoice.kind === 'url' ? 'Open link' : 'Open invoice';
    view.addEventListener('click', function () { viewInvoice(draftInvoice); });
    invoiceCurrent.appendChild(view);
  }

  function resetInvoiceForm(invoice) {
    draftInvoice = invoice ? normalizeInvoice(invoice) : null;
    invoiceBusy = false;
    invoiceFileInput.value = '';
    invoiceUrlInput.value = '';
    invoiceError.textContent = '';
    renderInvoicePreview();
  }

  function cleanQty(raw) {
    var text = String(raw).trim();
    if (text === '') return '';
    if (!/^\d+(\.\d+)?$/.test(text)) return null;
    var value = Number(text);
    if (!Number.isFinite(value) || value < 0) return null;
    return String(value);
  }

  function cleanMoney(raw) {
    var text = String(raw).trim();
    if (text === '') return '';
    if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
    var value = Number(text);
    if (!Number.isFinite(value) || value < 0 || value > 99999999.99) return null;
    return value.toFixed(2);
  }

  function isISODate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    var parts = value.split('-');
    var year = Number(parts[0]);
    var month = Number(parts[1]);
    var day = Number(parts[2]);
    var date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
  }

  function nextPoNumber(plant, records) {
    var escaped = String(plant).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var pattern = new RegExp('^' + escaped + '-(\\d{4,})$');
    var max = 0;
    records.forEach(function (po) {
      var match = pattern.exec(String(po.poNumber || '').trim());
      if (!match) return;
      var value = parseInt(match[1], 10);
      if (Number.isFinite(value) && value > max) max = value;
    });
    return plant + '-' + String(max + 1).padStart(4, '0');
  }

  function formatAmount(amount) {
    if (amount === '' || amount == null) return '';
    var value = Number(amount);
    if (!Number.isFinite(value)) return '';
    return moneyFormat.format(value);
  }

  var URL_KEY = 'po-tracker.script-url';
  var CODE_KEY = 'po-tracker.code';
  var CACHE_KEY = 'po-tracker.sheet-cache';
  var IMPORT_KEY = 'po-tracker.sheet-import';
  var sheetReady = false;

  function savedUrl() {
    try { return String(localStorage.getItem(URL_KEY) || '').trim(); } catch (err) { return ''; }
  }

  function savedCode() {
    try { return String(localStorage.getItem(CODE_KEY) || ''); } catch (err) { return ''; }
  }

  function sheetConfigured() {
    var url = savedUrl();
    return !!(url && savedCode() && /^https:\/\/script\.google\.com\//.test(url));
  }

  function setBanner(text) {
    var banner = document.getElementById('connection-banner');
    banner.textContent = text || '';
    banner.hidden = !text;
  }

  function readLocalRecords() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return [];
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeRecord).filter(function (record) { return record.poNumber; });
    } catch (err) {
      return [];
    }
  }

  function persistLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(pos));
      return true;
    } catch (err) {
      window.alert('Could not save in this browser. Export a JSON backup before leaving.');
      return false;
    }
  }

  function rememberCache() {
    if (!sheetConfigured()) return;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(pos));
    } catch (err) {}
  }

  function callSheet(action, payload) {
    var url = savedUrl();
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ action: action, code: savedCode() }, payload || {}))
    }).then(function (res) {
      return res.json();
    }).then(function (json) {
      if (!json || json.ok === false) {
        var err = new Error((json && json.error) || 'The sheet rejected that save.');
        err.code = json && json.error === 'unauthorized' ? 'unauthorized' : 'server';
        throw err;
      }
      return json;
    });
  }

  function fetchInvoiceFile(driveFileId) {
    if (!sheetConfigured()) return Promise.resolve(null);
    return callSheet('invoiceGet', { driveFileId: driveFileId }).then(function (json) {
      return { dataUrl: json.dataUrl, mime: json.mime, name: json.name };
    }).catch(function () { return null; });
  }

  function persist() {
    if (!sheetConfigured()) return Promise.resolve(persistLocal());
    rememberCache();
    return Promise.resolve(true);
  }

  function saveRemote(record) {
    if (!sheetConfigured()) {
      return Promise.resolve(persistLocal());
    }
    return callSheet('save', { record: record }).then(function (json) {
      if (json.record) {
        pos = pos.map(function (po) { return po.id === record.id ? normalizeRecord(json.record) : po; });
      }
      rememberCache();
      sheetReady = true;
      setBanner('');
      return true;
    }).catch(function (err) {
      window.alert(sheetError(err));
      return false;
    });
  }

  function deleteRemote(id) {
    if (!sheetConfigured()) return Promise.resolve(persistLocal());
    return callSheet('delete', { id: id }).then(function () {
      rememberCache();
      return true;
    }).catch(function (err) {
      window.alert(sheetError(err));
      return false;
    });
  }

  function sheetError(err) {
    if (err && err.code === 'unauthorized') return 'That access code was not accepted. Open Connection and enter the code from Code.gs.';
    if (err && err.message === 'duplicate po') return 'That PO number is already on the sheet.';
    if (err && err.message) return 'The sheet did not save that change (' + err.message + ').';
    return 'The Google Sheet did not answer. This change was not saved.';
  }

  function loadLocal() {
    var raw = null;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (err) { raw = null; }
    if (raw === null) {
      pos = SEED.map(normalizeRecord);
      persistLocal();
      return;
    }
    pos = readLocalRecords();
  }

  function loadCacheOrLocal() {
    try {
      var cached = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (Array.isArray(cached)) {
        pos = cached.map(normalizeRecord).filter(function (record) { return record.poNumber; });
        return;
      }
    } catch (err) {}
    loadLocal();
  }

  function maybeOfferImport() {
    var offer = document.getElementById('import-offer');
    var flag = '';
    try { flag = localStorage.getItem(IMPORT_KEY) || ''; } catch (err) { flag = ''; }
    var local = readLocalRecords();
    if (!sheetReady || flag === 'done' || flag === 'dismissed' || !local.length) {
      offer.hidden = true;
      return;
    }
    document.getElementById('import-offer-text').textContent =
      'This browser has ' + local.length + ' purchase order' + (local.length === 1 ? '' : 's') +
      ' saved locally. Upload any that are not already on the sheet? Existing sheet rows will not be replaced.';
    offer.hidden = false;
  }

  function loadFromSheet() {
    if (!savedUrl() || !savedCode()) {
      sheetReady = false;
      loadLocal();
      setBanner('The Google Sheet is not connected. Open Connection, paste the web app URL, and enter the access code. Until then, this page uses the purchase orders saved in this browser.');
      document.getElementById('import-offer').hidden = true;
      return Promise.resolve();
    }
    setBanner('Loading purchase orders from the Google Sheet…');
    return callSheet('list').then(function (json) {
      pos = (json.records || []).map(normalizeRecord).filter(function (record) { return record.poNumber; });
      sheetReady = true;
      rememberCache();
      setBanner('');
      maybeOfferImport();
    }).catch(function (err) {
      sheetReady = false;
      loadCacheOrLocal();
      if (err && err.code === 'unauthorized') {
        setBanner('That access code was not accepted. Open Connection and enter the code from Code.gs.');
      } else {
        setBanner('The Google Sheet could not be reached. The page is showing the last copy saved on this phone, if there is one. Changes will not be saved to the sheet until it answers.');
      }
    });
  }

  function setMessage(text) {
    messageEl.textContent = text || '';
  }

  function showError(text) {
    errorEl.textContent = text;
  }

  function fillSelect(select, values, placeholder) {
    select.replaceChildren();
    if (placeholder) {
      var blank = document.createElement('option');
      blank.value = '';
      blank.textContent = placeholder;
      select.appendChild(blank);
    }
    values.forEach(function (value) {
      var option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      select.appendChild(option);
    });
  }

  function ensurePlantOption(code) {
    Array.from(plantSelect.options).forEach(function (option) {
      if (PLANTS.indexOf(option.value) === -1) option.remove();
    });
    if (code && PLANTS.indexOf(code) === -1) {
      var option = document.createElement('option');
      option.value = code;
      option.textContent = code;
      plantSelect.appendChild(option);
    }
  }

  function matches(po) {
    if (statusFilter && po.status !== statusFilter) return false;
    if (vendorFilter && po.vendor !== vendorFilter) return false;
    var needle = query.trim().toLowerCase();
    if (!needle) return true;
    var haystack = [
      po.poNumber,
      po.vendor,
      po.date,
      po.amount,
      formatAmount(po.amount),
      po.status,
      po.notes,
      po.description,
      po.quantity,
      po.plant,
      invoiceShort(po.invoice),
      po.invoice && po.invoice.url ? po.invoice.url : '',
      po.invoice && po.invoice.name ? po.invoice.name : ''
    ].join(' ').toLowerCase();
    return haystack.indexOf(needle) !== -1;
  }

  function compare(a, b, key, dir) {
    var sign = dir === 'asc' ? 1 : -1;
    if (key === 'amount') {
      var aBlank = a.amount === '' || !Number.isFinite(Number(a.amount));
      var bBlank = b.amount === '' || !Number.isFinite(Number(b.amount));
      if (aBlank && bBlank) return 0;
      if (aBlank) return 1;
      if (bBlank) return -1;
      return (Number(a.amount) - Number(b.amount)) * sign;
    }
    if (key === 'invoice') {
      var aMissing = !a.invoice;
      var bMissing = !b.invoice;
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;
      if (bMissing) return -1;
      return invoiceShort(a.invoice).localeCompare(invoiceShort(b.invoice), undefined, { sensitivity: 'base' }) * sign;
    }
    return String(a[key] == null ? '' : a[key]).localeCompare(String(b[key] == null ? '' : b[key]), undefined, {
      numeric: true,
      sensitivity: 'base'
    }) * sign;
  }

  function sorted(list) {
    return list.slice().sort(function (a, b) {
      var primary = compare(a, b, sortKey, sortDir);
      if (primary !== 0) return primary;
      return String(a.poNumber).localeCompare(String(b.poNumber), undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  function applySortLabels() {
    var buttons = table.querySelectorAll('button[data-sort]');
    Array.prototype.forEach.call(buttons, function (button) {
      var key = button.dataset.sort;
      var label = button.dataset.label;
      var th = button.closest('th');
      if (key === sortKey) {
        button.textContent = label + (sortDir === 'asc' ? ' ▲' : ' ▼');
        th.setAttribute('aria-sort', sortDir === 'asc' ? 'ascending' : 'descending');
      } else {
        button.textContent = label;
        th.setAttribute('aria-sort', 'none');
      }
    });
  }

  function renderVendorOptions() {
    var vendors = [];
    pos.forEach(function (po) {
      if (po.vendor && vendors.indexOf(po.vendor) === -1) vendors.push(po.vendor);
    });
    vendors.sort(function (a, b) {
      return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
    vendorSelect.replaceChildren();
    var all = document.createElement('option');
    all.value = '';
    all.textContent = 'All vendors';
    vendorSelect.appendChild(all);
    vendors.forEach(function (vendor) {
      var option = document.createElement('option');
      option.value = vendor;
      option.textContent = vendor;
      vendorSelect.appendChild(option);
    });
    vendorSelect.value = vendors.indexOf(vendorFilter) !== -1 ? vendorFilter : '';
    vendorFilter = vendorSelect.value;
  }

  function cell(label) {
    var td = document.createElement('td');
    td.dataset.label = label;
    return td;
  }

  function actionButton(action, label, poNumber) {
    var button = document.createElement('button');
    button.type = 'button';
    button.dataset.action = action;
    button.className = action === 'delete' ? 'btn danger' : 'btn';
    button.textContent = label;
    button.setAttribute('aria-label', label + ' ' + poNumber);
    return button;
  }

  function renderRow(po) {
    var tr = document.createElement('tr');
    tr.dataset.id = po.id;

    var poTd = cell('PO number');
    var poEl = document.createElement('div');
    poEl.className = 'po-num';
    poEl.textContent = po.poNumber;
    poTd.appendChild(poEl);

    var vendorTd = cell('Vendor');
    var vendorEl = document.createElement('div');
    vendorEl.className = 'vendor-name';
    vendorEl.textContent = po.vendor;
    vendorTd.appendChild(vendorEl);
    var detail = [];
    if (po.quantity) detail.push('Qty ' + po.quantity);
    if (po.description) detail.push(po.description);
    if (detail.length) {
      var sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = detail.join(' — ');
      vendorTd.appendChild(sub);
    }

    var dateTd = cell('Date');
    dateTd.classList.add('date');
    dateTd.textContent = po.date;

    var amountTd = cell('Amount (USD)');
    amountTd.classList.add('amount');
    amountTd.textContent = formatAmount(po.amount);

    var statusTd = cell('Status');
    var select = document.createElement('select');
    select.className = 'status status-' + String(po.status).toLowerCase();
    select.setAttribute('aria-label', 'Status for ' + po.poNumber);
    STATUSES.forEach(function (status) {
      var option = document.createElement('option');
      option.value = status;
      option.textContent = status;
      if (status === po.status) option.selected = true;
      select.appendChild(option);
    });
    statusTd.appendChild(select);

    var notesTd = cell('Notes');
    notesTd.classList.add('notes');
    notesTd.textContent = po.notes;

    var invoiceTd = cell('Invoice');
    invoiceTd.classList.add('invoice');
    var invoiceCell = document.createElement('div');
    invoiceCell.className = 'invoice-cell';
    var invoiceName = document.createElement('div');
    invoiceName.className = po.invoice ? 'invoice-name' : 'invoice-none';
    invoiceName.textContent = po.invoice ? invoiceShort(po.invoice) : 'None';
    if (po.invoice && po.invoice.kind === 'url') invoiceName.title = po.invoice.url;
    if (po.invoice && po.invoice.kind === 'file') invoiceName.title = po.invoice.name || '';
    invoiceCell.appendChild(invoiceName);
    var invoiceActions = document.createElement('div');
    invoiceActions.className = 'row-actions';
    if (po.invoice && po.invoice.kind === 'url') {
      var link = document.createElement('a');
      link.className = 'btn';
      link.href = po.invoice.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open';
      link.setAttribute('aria-label', 'Open invoice link for ' + po.poNumber);
      invoiceActions.appendChild(link);
    } else if (po.invoice) {
      var openBtn = actionButton('view-invoice', 'Open', po.poNumber);
      openBtn.setAttribute('aria-label', 'Open invoice for ' + po.poNumber);
      invoiceActions.appendChild(openBtn);
    }
    var changeBtn = actionButton('invoice', po.invoice ? 'Change' : 'Add', po.poNumber);
    changeBtn.setAttribute('aria-label', (po.invoice ? 'Change invoice for ' : 'Add invoice for ') + po.poNumber);
    invoiceActions.appendChild(changeBtn);
    invoiceCell.appendChild(invoiceActions);
    invoiceTd.appendChild(invoiceCell);

    var actionsTd = cell('Actions');
    actionsTd.classList.add('actions');
    var wrap = document.createElement('div');
    wrap.className = 'row-actions';
    wrap.appendChild(actionButton('edit', 'Edit', po.poNumber));
    wrap.appendChild(actionButton('delete', 'Delete', po.poNumber));
    actionsTd.appendChild(wrap);

    tr.append(poTd, vendorTd, dateTd, amountTd, statusTd, notesTd, invoiceTd, actionsTd);
    return tr;
  }

  function render() {
    applySortLabels();
    renderVendorOptions();
    var visible = sorted(pos.filter(matches));
    countEl.textContent = visible.length === pos.length
      ? pos.length + (pos.length === 1 ? ' PO' : ' POs')
      : 'Showing ' + visible.length + ' of ' + pos.length;
    var fragment = document.createDocumentFragment();
    visible.forEach(function (po) { fragment.appendChild(renderRow(po)); });
    tbody.replaceChildren(fragment);
    emptyEl.hidden = visible.length !== 0;
    emptyEl.textContent = pos.length === 0
      ? 'No purchase orders yet. Use New PO to add one.'
      : 'No purchase orders match the current search or filters.';
  }

  function openNew() {
    editingId = null;
    form.reset();
    ensurePlantOption('023');
    plantSelect.value = '023';
    dateInput.value = todayISO();
    statusInput.value = 'Open';
    vendorInput.value = '';
    descriptionInput.value = '';
    quantityInput.value = '';
    amountInput.value = '';
    notesInput.value = '';
    resetInvoiceForm(null);
    poNumberInput.value = nextPoNumber('023', pos);
    poNumberAuto = true;
    hint.textContent = 'Generated from the plant code. You can type over it.';
    errorEl.textContent = '';
    dialogTitle.textContent = 'New purchase order';
    if (!dialog.open) dialog.showModal();
    poNumberInput.focus();
  }

  function openEdit(id, focusInvoice) {
    var po = pos.find(function (item) { return item.id === id; });
    if (!po) return;
    editingId = id;
    poNumberAuto = false;
    ensurePlantOption(po.plant);
    poNumberInput.value = po.poNumber;
    plantSelect.value = po.plant || '023';
    dateInput.value = po.date;
    vendorInput.value = po.vendor;
    descriptionInput.value = po.description;
    quantityInput.value = po.quantity;
    amountInput.value = po.amount;
    statusInput.value = STATUSES.indexOf(po.status) !== -1 ? po.status : 'Open';
    notesInput.value = po.notes;
    resetInvoiceForm(po.invoice);
    hint.textContent = 'Any format is fine, including older PO numbers.';
    errorEl.textContent = '';
    dialogTitle.textContent = 'Edit purchase order';
    if (!dialog.open) dialog.showModal();
    if (focusInvoice) {
      var scroller = document.querySelector('#po-dialog .dialog-body');
      var box = document.getElementById('invoice-box');
      scroller.scrollTop = box.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    } else {
      vendorInput.focus();
    }
  }

  async function saveForm(event) {
    event.preventDefault();
    errorEl.textContent = '';
    if (invoiceBusy) {
      showError('Still reading the invoice file.');
      return;
    }
    if (invoiceUrlInput.value.trim()) {
      var parsedUrl = parseInvoiceUrl(invoiceUrlInput.value);
      if (parsedUrl.error) {
        invoiceError.textContent = parsedUrl.error;
        showError(parsedUrl.error);
        invoiceUrlInput.focus();
        return;
      }
      if (parsedUrl.invoice) draftInvoice = parsedUrl.invoice;
    }
    var poNumber = poNumberInput.value.trim();
    var plant = plantSelect.value;
    var date = dateInput.value;
    var vendor = vendorInput.value.trim();
    var description = descriptionInput.value.trim();
    var quantity = cleanQty(quantityInput.value);
    var amount = cleanMoney(amountInput.value);
    var status = statusInput.value;
    var notes = notesInput.value.trim();

    if (!poNumber) {
      showError('PO number is required.');
      poNumberInput.focus();
      return;
    }
    var duplicate = pos.some(function (po) {
      return po.id !== editingId && po.poNumber.toLowerCase() === poNumber.toLowerCase();
    });
    if (duplicate) {
      showError('That PO number is already used.');
      poNumberInput.focus();
      return;
    }
    if (!date || !isISODate(date)) {
      showError('Enter a valid date.');
      dateInput.focus();
      return;
    }
    if (!vendor) {
      showError('Vendor is required.');
      vendorInput.focus();
      return;
    }
    if (quantity == null) {
      showError('Enter a quantity that is blank or zero or greater.');
      quantityInput.focus();
      return;
    }
    if (amount == null) {
      showError('Enter an amount that is blank or zero or greater.');
      amountInput.focus();
      return;
    }
    if (STATUSES.indexOf(status) === -1) {
      showError('Choose a status.');
      statusInput.focus();
      return;
    }

    var existing = editingId ? pos.find(function (po) { return po.id === editingId; }) : null;
    var record = Object.assign({}, existing || {}, {
      id: existing ? existing.id : uid(),
      poNumber: poNumber,
      plant: plant,
      date: date,
      vendor: vendor,
      description: description,
      quantity: quantity,
      amount: amount,
      status: status,
      notes: notes,
      invoice: draftInvoice,
      createdAt: existing ? existing.createdAt : Date.now()
    });

    var previous = pos.slice();
    if (existing) {
      pos = pos.map(function (po) { return po.id === record.id ? record : po; });
    } else {
      pos = pos.concat([record]);
    }
    var saved = sheetConfigured() ? await saveRemote(record) : persistLocal();
    if (!saved) {
      pos = previous;
      return;
    }
    dialog.close();
    render();
    var verb = existing ? 'Updated' : 'Added';
    setMessage(matches(record)
      ? verb + ' ' + record.poNumber + '.'
      : verb + ' ' + record.poNumber + '. It is hidden by the current search or filters.');
  }

  async function setStatus(id, status) {
    if (STATUSES.indexOf(status) === -1) return;
    var po = pos.find(function (item) { return item.id === id; });
    if (!po || po.status === status) return;
    var previous = po.status;
    po.status = status;
    var saved = sheetConfigured() ? await saveRemote(po) : persistLocal();
    if (!saved) {
      po.status = previous;
      render();
      return;
    }
    render();
    setMessage('Updated ' + po.poNumber + ' to ' + status + '.');
  }

  async function removePo(id) {
    var po = pos.find(function (item) { return item.id === id; });
    if (!po) return;
    if (!window.confirm('Delete PO ' + po.poNumber + '? This cannot be undone.')) return;
    var previous = pos.slice();
    pos = pos.filter(function (item) { return item.id !== id; });
    var saved = sheetConfigured() ? await deleteRemote(id) : persistLocal();
    if (!saved) {
      pos = previous;
      render();
      return;
    }
    if (vendorFilter && !pos.some(function (item) { return item.vendor === vendorFilter; })) {
      vendorFilter = '';
    }
    render();
    setMessage('Deleted ' + po.poNumber + '.');
  }

  function csvEscape(value) {
    var text = value == null ? '' : String(value);
    if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  function toCSV(records) {
    var headers = ['PO number', 'Plant', 'Date', 'Vendor', 'Description', 'Quantity', 'Amount', 'Status', 'Notes', 'Invoice'];
    var lines = [headers.map(csvEscape).join(',')];
    records.forEach(function (po) {
      lines.push([
        po.poNumber,
        po.plant,
        po.date,
        po.vendor,
        po.description,
        po.quantity,
        po.amount,
        po.status,
        po.notes,
        po.invoice && po.invoice.kind === 'url' ? po.invoice.url : (po.invoice && po.invoice.name ? po.invoice.name : '')
      ].map(csvEscape).join(','));
    });
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function download(filename, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function parseBackup(text) {
    var data = JSON.parse(text);
    if (!Array.isArray(data)) return null;
    var records = [];
    var seenNumbers = new Set();
    var seenIds = new Set();
    for (var i = 0; i < data.length; i += 1) {
      var item = data[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
      var record = normalizeRecord(item);
      if (!record.poNumber) return null;
      var numberKey = record.poNumber.toLowerCase();
      if (seenNumbers.has(numberKey)) return null;
      seenNumbers.add(numberKey);
      if (seenIds.has(record.id)) record.id = uid();
      seenIds.add(record.id);
      records.push(record);
    }
    return records;
  }

  function importFile(file) {
    var reader = new FileReader();
    reader.onerror = function () {
      window.alert('Could not read that file.');
    };
    reader.onload = function () {
      var records;
      try {
        records = parseBackup(String(reader.result));
      } catch (err) {
        records = null;
      }
      if (!records) {
        window.alert('That file is not a PO Tracker JSON backup.');
        return;
      }
      var noun = records.length === 1 ? 'purchase order' : 'purchase orders';
      var ok = window.confirm(sheetConfigured()
        ? 'Add purchase orders from this file that are not already on the sheet? Existing sheet rows will not be replaced or removed.'
        : 'Replace the purchase orders in this browser with ' + records.length + ' ' + noun + ' from this file?');
      if (!ok) return;
      var previous = pos.slice();
      if (sheetConfigured()) {
        callSheet('merge', { records: records }).then(function (json) {
          pos = (json.records || []).map(normalizeRecord).filter(function (record) { return record.poNumber; });
          rememberCache();
          statusFilter = '';
          vendorFilter = '';
          statusFilterSelect.value = '';
          query = '';
          searchInput.value = '';
          render();
          setMessage('Added ' + json.added + ' purchase orders. ' + json.skipped + ' were already on the sheet or could not be added.');
        }).catch(function (err) {
          window.alert(sheetError(err));
        });
        return;
      }
      pos = records;
      if (!persistLocal()) {
        pos = previous;
        return;
      }
      statusFilter = '';
      vendorFilter = '';
      statusFilterSelect.value = '';
      query = '';
      searchInput.value = '';
      render();
      setMessage('Imported ' + records.length + ' purchase orders.');
    };
    reader.readAsText(file);
  }

  fillSelect(statusFilterSelect, STATUSES, 'All statuses');
  fillSelect(statusInput, STATUSES);
  fillSelect(plantSelect, PLANTS);
  plantSelect.value = '023';

  searchInput.addEventListener('input', function () {
    query = searchInput.value;
    render();
  });

  statusFilterSelect.addEventListener('change', function () {
    statusFilter = statusFilterSelect.value;
    render();
  });

  vendorSelect.addEventListener('change', function () {
    vendorFilter = vendorSelect.value;
    render();
  });

  table.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-sort]');
    if (!button) return;
    var key = button.dataset.sort;
    if (sortKey === key) {
      sortDir = sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      sortKey = key;
      sortDir = key === 'date' || key === 'amount' ? 'desc' : 'asc';
    }
    render();
  });

  tbody.addEventListener('change', function (event) {
    var select = event.target.closest('select.status');
    if (!select) return;
    var row = select.closest('tr');
    if (!row) return;
    setStatus(row.dataset.id, select.value);
  });

  tbody.addEventListener('click', function (event) {
    var button = event.target.closest('button[data-action]');
    if (!button) return;
    var row = button.closest('tr');
    if (!row) return;
    if (button.dataset.action === 'edit') openEdit(row.dataset.id);
    if (button.dataset.action === 'invoice') openEdit(row.dataset.id, true);
    if (button.dataset.action === 'view-invoice') {
      var record = pos.find(function (item) { return item.id === row.dataset.id; });
      if (record && record.invoice) viewInvoice(record.invoice);
    }
    if (button.dataset.action === 'delete') removePo(row.dataset.id);
  });

  document.getElementById('new-po').addEventListener('click', openNew);
  document.getElementById('cancel-po').addEventListener('click', function () {
    dialog.close();
  });
  form.addEventListener('submit', saveForm);

  plantSelect.addEventListener('change', function () {
    if (editingId || !poNumberAuto) return;
    poNumberInput.value = nextPoNumber(plantSelect.value, pos);
    hint.textContent = 'Generated from the plant code. You can type over it.';
  });

  poNumberInput.addEventListener('input', function () {
    var empty = poNumberInput.value.trim() === '';
    poNumberAuto = empty;
    if (editingId) return;
    hint.textContent = empty
      ? 'Generated from the plant code. You can type over it.'
      : 'Custom number, including older formats.';
  });

  document.getElementById('export-csv').addEventListener('click', function () {
    download('po-tracker-' + todayISO() + '.csv', toCSV(pos), 'text/csv;charset=utf-8');
  });

  document.getElementById('export-json').addEventListener('click', function () {
    download('po-tracker-' + todayISO() + '.json', JSON.stringify(pos, null, 2), 'application/json');
  });

  invoiceFileInput.addEventListener('change', function () {
    var file = invoiceFileInput.files && invoiceFileInput.files[0];
    invoiceFileInput.value = '';
    if (!file) return;
    invoiceBusy = true;
    invoiceError.textContent = 'Reading invoice…';
    fileToInvoice(file).then(function (invoice) {
      draftInvoice = invoice;
      invoiceUrlInput.value = '';
      invoiceError.textContent = '';
      renderInvoicePreview();
    }).catch(function (err) {
      invoiceError.textContent = err && err.message ? err.message : 'Could not attach that file.';
    }).then(function () {
      invoiceBusy = false;
    });
  });

  document.getElementById('invoice-use-url').addEventListener('click', function () {
    var parsed = parseInvoiceUrl(invoiceUrlInput.value);
    if (parsed.error) {
      invoiceError.textContent = parsed.error;
      return;
    }
    if (!parsed.invoice) {
      invoiceError.textContent = 'Enter an invoice link.';
      return;
    }
    draftInvoice = parsed.invoice;
    invoiceError.textContent = '';
    renderInvoicePreview();
  });

  invoiceRemoveButton.addEventListener('click', function () {
    draftInvoice = null;
    invoiceUrlInput.value = '';
    invoiceError.textContent = '';
    renderInvoicePreview();
  });

  document.getElementById('import-file').addEventListener('change', function (event) {
    var file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    importFile(file);
  });

  dialog.addEventListener('close', function () {
    editingId = null;
    poNumberAuto = true;
    errorEl.textContent = '';
  });

  document.getElementById('open-connection').addEventListener('click', function () {
    document.getElementById('script-url').value = savedUrl();
    document.getElementById('access-code').value = savedCode();
    document.getElementById('connect-error').textContent = '';
    document.getElementById('connect-dialog').showModal();
  });

  document.getElementById('cancel-connect').addEventListener('click', function () {
    document.getElementById('connect-dialog').close();
  });

  document.getElementById('connect-form').addEventListener('submit', function (event) {
    event.preventDefault();
    var url = document.getElementById('script-url').value.trim();
    var code = document.getElementById('access-code').value;
    var error = document.getElementById('connect-error');
    if (!/^https:\/\/script\.google\.com\//.test(url)) {
      error.textContent = 'Paste the web app URL. It starts with https://script.google.com/.';
      return;
    }
    if (!code) {
      error.textContent = 'Enter the access code from Code.gs.';
      return;
    }
    try {
      localStorage.setItem(URL_KEY, url);
      localStorage.setItem(CODE_KEY, code);
    } catch (err) {
      error.textContent = 'Could not save the connection on this phone.';
      return;
    }
    document.getElementById('connect-dialog').close();
    loadFromSheet().then(render);
  });

  document.getElementById('import-local').addEventListener('click', function () {
    var local = readLocalRecords();
    if (!sheetReady || !local.length) return;
    callSheet('merge', { records: local }).then(function (json) {
      pos = (json.records || []).map(normalizeRecord).filter(function (record) { return record.poNumber; });
      rememberCache();
      try { localStorage.setItem(IMPORT_KEY, 'done'); } catch (err) {}
      document.getElementById('import-offer').hidden = true;
      render();
      setMessage('Uploaded ' + json.added + ' purchase orders. ' + json.skipped + ' were already on the sheet.');
    }).catch(function (err) {
      window.alert(sheetError(err));
    });
  });

  document.getElementById('dismiss-import').addEventListener('click', function () {
    try { localStorage.setItem(IMPORT_KEY, 'dismissed'); } catch (err) {}
    document.getElementById('import-offer').hidden = true;
  });

  loadLocal();
  render();
  loadFromSheet().then(render);
})();
