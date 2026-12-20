/**
 * Penyimpanan Google untuk Administrasi Paguyuban QG6.
 * Data  : satu tab per jenis data di Google Sheet ini (kolom pertama = id).
 * Foto  : folder "Foto KK-KTP QG6" di Google Drive pemilik Sheet.
 * Akses : aplikasi Netlify memanggil web app ini dengan kode rahasia (Script Property SECRET).
 *
 * Cara pasang: lihat PANDUAN di README atau pesan di thread.
 */
const COLS = ['config', 'warga', 'iuran', 'kas', 'kegiatan', 'pengurus', 'ronda', 'laporan', 'jimpitan'];
const FOLDER_NAME = 'Foto KK-KTP QG6';

function doGet() {
  return out_({ ok: true, info: 'Penyimpanan QG6 aktif.' });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (x) { return out_({ error: 'bad json' }); }
  const secret = PropertiesService.getScriptProperties().getProperty('SECRET');
  if (!secret || req.secret !== secret) return out_({ error: 'forbidden' });
  try {
    switch (req.action) {
      case 'ping': return out_({ ok: true });
      case 'list': return out_({ docs: listAll_(req.exclude || []) });
      case 'put': return withLock_(() => { putDoc_(req.col, req.id, req.data); return out_({ ok: true }); });
      case 'del': return withLock_(() => { delDoc_(req.col, req.id); return out_({ ok: true }); });
      case 'bulk': return withLock_(() => { (req.docs || []).forEach(d => putDoc_(d.col, d.id, d.data)); return out_({ imported: (req.docs || []).length }); });
      case 'fotoPut': return out_(fotoPut_(req.id, req.type, req.b64));
      case 'fotoGet': return out_(fotoGet_(req.id));
      case 'fotoDel': return out_(fotoDel_(req.id));
      default: return out_({ error: 'unknown action' });
    }
  } catch (x) {
    return out_({ error: String(x && x.message || x) });
  }
}

function out_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function checkCol_(col) {
  if (COLS.indexOf(col) < 0) throw new Error('col');
}
function sheet_(col) {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(col);
  if (!sh) { sh = ss.insertSheet(col); sh.getRange(1, 1).setValue('id'); sh.setFrozenRows(1); sh.setFrozenColumns(1); }
  return sh;
}
// Nilai sel: angka dan teks apa adanya, objek/daftar sebagai JSON.
function toCell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  if (typeof v === 'string' && v.charAt(0) === '=') return "'" + v; // jangan jadi rumus
  return v;
}
function fromCell_(v) {
  if (v === '' || v === null) return undefined;
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (typeof v === 'string' && v.slice(0, 2) === "'=") return v.slice(1);
  if (typeof v === 'string' && /^[\[{]/.test(v)) { try { return JSON.parse(v); } catch (x) {} }
  return v;
}
function readSheet_(sh) {
  const vals = sh.getDataRange().getValues();
  const head = vals[0] || [];
  const rows = [];
  for (let r = 1; r < vals.length; r++) {
    const id = String(vals[r][0] || '');
    if (!id) continue;
    const data = {};
    for (let c = 1; c < head.length; c++) {
      if (!head[c]) continue;
      const v = fromCell_(vals[r][c]);
      if (v !== undefined) data[head[c]] = v;
    }
    rows.push({ id: id, data: data, row: r + 1 });
  }
  return { head: head, rows: rows };
}
function listAll_(exclude) {
  const docs = [];
  COLS.forEach(col => {
    if (exclude.indexOf(col) >= 0) return;
    const sh = SpreadsheetApp.getActive().getSheetByName(col);
    if (!sh) return;
    readSheet_(sh).rows.forEach(r => docs.push({ col: col, id: r.id, data: r.data }));
  });
  return docs;
}
function putDoc_(col, id, data) {
  checkCol_(col);
  const sh = sheet_(col);
  const cur = readSheet_(sh);
  const head = cur.head.slice();
  Object.keys(data).forEach(k => { if (head.indexOf(k) < 0) head.push(k); });
  if (head.length > cur.head.length) sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold');
  const row = head.map((h, i) => i === 0 ? String(id) : toCell_(data[h]));
  const ex = cur.rows.find(r => r.id === String(id));
  const at = ex ? ex.row : sh.getLastRow() + 1;
  // Teks tetap teks (tanggal, jam, nomor HP tidak diubah Sheets), angka tetap angka.
  const fmt = row.map(v => typeof v === 'string' ? '@' : 'General');
  const rg = sh.getRange(at, 1, 1, row.length);
  rg.setNumberFormats([fmt]);
  rg.setValues([row]);
}
function delDoc_(col, id) {
  checkCol_(col);
  const sh = sheet_(col);
  const ex = readSheet_(sh).rows.find(r => r.id === String(id));
  if (ex) sh.deleteRow(ex.row);
}
function folder_() {
  const parents = DriveApp.getFileById(SpreadsheetApp.getActive().getId()).getParents();
  const base = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  const it = base.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : base.createFolder(FOLDER_NAME);
}
function findFoto_(id) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('id');
  const it = folder_().searchFiles("title contains '" + id + "' and trashed = false");
  return it.hasNext() ? it.next() : null;
}
function fotoPut_(id, type, b64) {
  if (!/^[a-f0-9]{32}$/.test(id)) throw new Error('id');
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[type] || 'jpg';
  const blob = Utilities.newBlob(Utilities.base64Decode(b64), type, id + '.' + ext);
  folder_().createFile(blob);
  return { ok: true };
}
function fotoGet_(id) {
  const f = findFoto_(id);
  if (!f) return { error: 'not found' };
  const b = f.getBlob();
  return { type: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
}
function fotoDel_(id) {
  const f = findFoto_(id);
  if (f) f.setTrashed(true);
  return { deleted: true };
}
