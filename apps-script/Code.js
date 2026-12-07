const HEADERS = ['Thời gian', 'Tên', 'Quan hệ', 'Bên', 'Lời chúc', 'Hiện'];
const SIDE_VALUES = ['nha-trai', 'nha-gai'];

function setup() {
  const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
  if (!spreadsheet) throw new Error('Chạy setup từ dự án gắn với Google Sheet.');

  const tabs = spreadsheet.getSheets();
  const sheet = tabs.find((tab) => {
    const [headers] = tab.getRange(1, 1, 1, HEADERS.length).getDisplayValues();
    return HEADERS.every((header, column) => headers[column].trim() === header);
  }) || (tabs.length === 1 && tabs[0].getLastRow() === 0 ? tabs[0] : null);
  if (!sheet) throw new Error('Không tìm thấy trang tính có sáu cột của sổ lời chúc.');

  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS])
    .setBackground('#7a1420').setFontColor('#ffffff').setFontWeight('bold');
  sheet.setFrozenRows(1);
  const dataRows = sheet.getMaxRows() - 1;
  sheet.getRange(2, 1, dataRows, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
  sheet.getRange(2, 6, dataRows, 1).setDataValidation(checkboxRule_());
  PropertiesService.getScriptProperties().setProperties({
    spreadsheetId: spreadsheet.getId(),
    sheetId: String(sheet.getSheetId()),
  });
}

/* ====================== CHECK-IN ẢNH ======================
 * Ảnh lưu trong thư mục Google Drive (tạo bởi setupCheckin), mỗi lượt check-in là 1 hàng ở trang tính "Check-in".
 * Bỏ tick cột "Hiện" để ẩn ảnh khỏi trang cưới.
 */
const CHECKIN_HEADERS = ['Thời gian', 'Tên', 'Lời nhắn', 'Ảnh', 'File ID', 'Hiện'];
const CHECKIN_TAB = 'Check-in';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // ảnh đã được trang web nén (~1280px JPEG), giới hạn 2MB
const CACHE_SECONDS = 10;                // gom các lượt hỏi liên tục của khách -> nhẹ cho Apps Script

/** Chạy 1 lần (sau setup) trong trình sửa Apps Script để tạo trang tính "Check-in" + thư mục ảnh trên Drive. */
function setupCheckin() {
  const props = PropertiesService.getScriptProperties();
  const { spreadsheetId } = props.getProperties();
  if (!spreadsheetId) throw new Error('Chạy setup trước.');
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheet = spreadsheet.getSheetByName(CHECKIN_TAB) || spreadsheet.insertSheet(CHECKIN_TAB);
  sheet.getRange(1, 1, 1, CHECKIN_HEADERS.length).setValues([CHECKIN_HEADERS])
    .setBackground('#7a1420').setFontColor('#ffffff').setFontWeight('bold');
  sheet.setFrozenRows(1);
  const dataRows = sheet.getMaxRows() - 1;
  sheet.getRange(2, 1, dataRows, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
  sheet.getRange(2, 6, dataRows, 1).setDataValidation(checkboxRule_());
  let folderId = props.getProperty('checkinFolderId');
  let folder = null;
  try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
  if (!folder) {
    folder = DriveApp.createFolder('Thiệp cưới Đông & Châu · Check-in');
    folderId = folder.getId();
  }
  props.setProperties({ checkinSheetId: String(sheet.getSheetId()), checkinFolderId: folderId });
  return 'Xong: trang tính "' + CHECKIN_TAB + '" + thư mục ảnh ' + folder.getUrl();
}

function doGet(event) {
  const type = event && event.parameter && event.parameter.type;
  const cache = CacheService.getScriptCache();
  const key = type === 'checkins' ? 'get:checkins' : 'get:wishes';
  const hit = cache.get(key);
  if (hit) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);
  const out = type === 'checkins' ? getCheckins_() : getWishes_();
  const body = JSON.stringify(out);
  if (out.ok && body.length < 90000) cache.put(key, body, CACHE_SECONDS);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function getCheckins_() {
  try {
    const sheet = checkinSheet_();
    const lastRow = sheet.getLastRow();
    const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, CHECKIN_HEADERS.length).getValues() : [];
    const checkins = rows
      .filter(([t, name, , , fileId, visible]) => t instanceof Date && name && fileId && visible === true)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 60)
      .map(([t, name, caption, , fileId]) => ({
        t: t.toISOString(), name: String(name), caption: String(caption), id: String(fileId),
        src: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(String(fileId)) + '&sz=w1000',
      }));
    return { ok: true, checkins };
  } catch (error) {
    console.error(error);
    return { ok: false, error: 'Không thể tải ảnh check-in lúc này.' };
  }
}

function getWishes_() {
  try {
    const sheet = wishesSheet_();
    const lastRow = sheet.getLastRow();
    const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues() : [];
    const wishes = rows
      .filter(([t, name, , , message, visible]) => t instanceof Date && name && message && visible === true)
      .reverse()
      .sort((a, b) => b[0] - a[0])
      .map(([t, name, relation, side, message]) => ({
        t: t.toISOString(), name: String(name), relation: String(relation), side: String(side), message: String(message),
      }));
    return { ok: true, wishes };
  } catch (error) {
    console.error(error);
    return { ok: false, error: 'Không thể tải lời chúc lúc này.' };
  }
}

function doPost(event) {
  const body = event && event.postData && event.postData.contents;
  if (!body || body.length > 3000000) return json_({ ok: false, error: 'Dữ liệu gửi không hợp lệ.' });

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return json_({ ok: false, error: 'Dữ liệu gửi không hợp lệ.' });
  }
  if (data && data.type === 'checkin') return postCheckin_(data);
  if (body.length > 16000) return json_({ ok: false, error: 'Dữ liệu gửi không hợp lệ.' });
  const name = text_(data?.name);
  const message = text_(data?.message);
  const relation = text_(data?.relation);
  const side = text_(data?.side);
  if (!name || name.length > 80 || !message || message.length > 1000 || relation.length > 80 ||
      (side && !SIDE_VALUES.includes(side))) {
    return json_({ ok: false, error: 'Kiểm tra lại tên, lời chúc và các thông tin đã điền.' });
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
    const sheet = wishesSheet_();
    const row = lastDataRow_(sheet) + 1;
    if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
    sheet.getRange(row, 6).setDataValidation(checkboxRule_());
    sheet.getRange(row, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
    sheet.getRange(row, 1, 1, HEADERS.length)
      .setValues([[new Date(), literal_(name), literal_(relation), side, literal_(message), true]]);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('get:wishes');
    return json_({ ok: true });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: 'Không thể lưu lời chúc lúc này.' });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function postCheckin_(data) {
  const name = text_(data.name);
  const caption = text_(data.caption);
  const image = typeof data.image === 'string' ? data.image : '';
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
  if (!name || name.length > 80 || caption.length > 300 || !m) {
    return json_({ ok: false, error: 'Kiểm tra lại tên, ảnh và lời nhắn.' });
  }
  let bytes;
  try { bytes = Utilities.base64Decode(m[2]); } catch (e) { return json_({ ok: false, error: 'Ảnh không hợp lệ.' }); }
  if (bytes.length > MAX_IMAGE_BYTES) return json_({ ok: false, error: 'Ảnh quá lớn.' });

  const lock = LockService.getScriptLock();
  try {
    const folderId = PropertiesService.getScriptProperties().getProperty('checkinFolderId');
    if (!folderId) throw new Error('Chưa chạy setupCheckin.');
    const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
    const stamp = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyyMMdd-HHmmss');
    const file = DriveApp.getFolderById(folderId)
      .createFile(Utilities.newBlob(bytes, m[1], stamp + '-' + name.replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40) + '.' + ext));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); // để trang cưới hiện được ảnh
    file.setDescription(caption);

    lock.waitLock(10000);
    const sheet = checkinSheet_();
    const row = lastDataRowOf_(sheet, CHECKIN_HEADERS.length - 1) + 1;
    if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
    sheet.getRange(row, 6).setDataValidation(checkboxRule_());
    sheet.getRange(row, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
    const t = new Date();
    sheet.getRange(row, 1, 1, CHECKIN_HEADERS.length)
      .setValues([[t, literal_(name), literal_(caption), file.getUrl(), file.getId(), true]]);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('get:checkins');
    return json_({ ok: true, checkin: {
      t: t.toISOString(), name, caption, id: file.getId(),
      src: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(file.getId()) + '&sz=w1000',
    } });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: 'Không thể lưu ảnh lúc này.' });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function checkinSheet_() {
  const { spreadsheetId, checkinSheetId } = PropertiesService.getScriptProperties().getProperties();
  if (!spreadsheetId || !checkinSheetId) throw new Error('Chưa chạy setupCheckin.');
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetById(Number(checkinSheetId));
  if (!sheet) throw new Error('Không tìm thấy trang tính Check-in.');
  return sheet;
}

function lastDataRowOf_(sheet, columns) {
  const last = sheet.getLastRow();
  if (last < 1) return 1;
  const rows = sheet.getRange(1, 1, last, columns).getValues();
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index].some((value) => value !== '')) return index + 1;
  }
  return 1;
}

function wishesSheet_() {
  const { spreadsheetId, sheetId } = PropertiesService.getScriptProperties().getProperties();
  if (!spreadsheetId || !sheetId) throw new Error('Chưa chạy setup.');
  const sheet = SpreadsheetApp.openById(spreadsheetId).getSheetById(Number(sheetId));
  if (!sheet) throw new Error('Không tìm thấy trang tính lời chúc.');
  return sheet;
}

function lastDataRow_(sheet) {
  // Ô tick trống có thể được Sheets tính là dữ liệu. Chỉ xét các cột nội dung.
  const rows = sheet.getRange(1, 1, sheet.getLastRow(), HEADERS.length - 1).getValues();
  for (let index = rows.length - 1; index >= 0; index--) {
    if (rows[index].some((value) => value !== '')) return index + 1;
  }
  return 1;
}

function checkboxRule_() {
  return SpreadsheetApp.newDataValidation().requireCheckbox().setAllowInvalid(false).build();
}

function text_(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function literal_(value) {
  return /^[=+@'-]/.test(value) ? "'" + value : value;
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
