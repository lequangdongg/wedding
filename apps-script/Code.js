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

/* ====================== CHECK-IN ẢNH / VIDEO ======================
 * Ảnh, video lưu trong thư mục Google Drive (tạo bởi setupCheckin), mỗi lượt check-in là 1 hàng ở trang tính "Check-in".
 * Video: cột "Ảnh" là link video, "File ID" là ảnh bìa (trang web tự tạo), cột G "Video ID" là file video.
 * Video lớn (tới 5 phút): trang web gọi type 'upload-start' -> Apps Script mở 1 phiên tải lên Drive (resumable)
 * trong thư mục check-in và trả về đường dẫn phiên; trình duyệt gửi file thẳng tới Drive, xong thì gửi type 'checkin' kèm videoId.
 * Bỏ tick cột "Hiện" để ẩn khỏi trang cưới.
 */
const CHECKIN_HEADERS = ['Thời gian', 'Tên', 'Lời nhắn', 'Ảnh', 'File ID', 'Hiện'];
const CHECKIN_TAB = 'Check-in';
const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // ảnh đã được trang web nén (~1280px JPEG), giới hạn 2MB
const MAX_VIDEO_BYTES = 13 * 1024 * 1024; // video gửi kèm (base64, dự phòng), giới hạn 13MB
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024; // video tải thẳng lên Drive (tối đa 5 phút), giới hạn 200MB
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-m4v': 'm4v', 'video/3gpp': '3gp' };
const VIDEO_COL = 7;                      // cột G: Video ID (ngoài 6 cột gốc, để không ảnh hưởng hàng cũ)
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
  videoHeader_(sheet);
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
    const rows = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, VIDEO_COL).getValues() : [];
    const checkins = rows
      .filter(([t, name, , , fileId, visible]) => t instanceof Date && name && fileId && visible === true)
      .sort((a, b) => b[0] - a[0])
      .slice(0, 60)
      .map(([t, name, caption, , fileId, , videoId]) => {
        const item = {
          t: t.toISOString(), name: String(name), caption: String(caption), id: String(fileId),
          src: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(String(fileId)) + '&sz=w1000',
        };
        if (videoId) item.video = String(videoId);
        return item;
      });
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
  if (!body || body.length > 22000000) return json_({ ok: false, error: 'Dữ liệu gửi không hợp lệ.' });

  let data;
  try {
    data = JSON.parse(body);
  } catch {
    return json_({ ok: false, error: 'Dữ liệu gửi không hợp lệ.' });
  }
  if (data && data.type === 'checkin') return postCheckin_(data);
  if (data && data.type === 'upload-start') return startUpload_(data);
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

/** Mở phiên tải video lên Drive (resumable) trong thư mục check-in; trình duyệt tự gửi file tới đường dẫn trả về. */
function startUpload_(data) {
  const name = text_(data.name);
  const mime = text_(data.mime).split(';')[0];
  const size = Number(data.size);
  if (!name || name.length > 80 || !VIDEO_TYPES[mime] || !(size > 0) || size > MAX_UPLOAD_BYTES) {
    return json_({ ok: false, error: size > MAX_UPLOAD_BYTES ? 'Video quá lớn.' : 'Video không hợp lệ.' });
  }
  try {
    const folderId = PropertiesService.getScriptProperties().getProperty('checkinFolderId');
    if (!folderId) throw new Error('Chưa chạy setupCheckin.');
    const stamp = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyyMMdd-HHmmss');
    const fileName = stamp + '-' + name.replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40) + '.' + VIDEO_TYPES[mime];
    const headers = {
      Authorization: 'Bearer ' + ScriptApp.getOAuthToken(),
      'X-Upload-Content-Type': mime,
      'X-Upload-Content-Length': String(size),
    };
    // Origin của trang cưới -> Drive cho phép trình duyệt gửi file tới phiên này (CORS)
    const origin = typeof data.origin === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(data.origin) ? data.origin : '';
    const open = (withOrigin) => UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
      headers: withOrigin && origin ? Object.assign({ Origin: origin }, headers) : headers,
      payload: JSON.stringify({ name: fileName, parents: [folderId], mimeType: mime }),
    });
    let res;
    try { res = open(true); } catch (e) { res = open(false); }
    const all = res.getAllHeaders();
    const url = all.Location || all.location;
    if (res.getResponseCode() !== 200 || !url) throw new Error('Drive ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
    return json_({ ok: true, upload: url });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: 'Chưa mở được phiên tải video.' });
  }
}

/** Video đã tải thẳng lên Drive: phải nằm trong thư mục check-in, đúng loại video, vừa tạo trong 1 ngày. */
function uploadedVideo_(videoId, folderId) {
  if (typeof videoId !== 'string' || !/^[\w-]{10,}$/.test(videoId)) return null;
  try {
    const file = DriveApp.getFileById(videoId);
    const parents = file.getParents();
    let inFolder = false;
    while (parents.hasNext()) if (parents.next().getId() === folderId) inFolder = true;
    if (!inFolder || !/^video\//.test(file.getMimeType()) || file.getSize() > MAX_UPLOAD_BYTES) return null;
    if (Date.now() - file.getDateCreated().getTime() > 24 * 3600 * 1000) return null;
    return file;
  } catch (e) {
    return null;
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
  // video (tuỳ chọn): ảnh ở trên là ảnh bìa
  let vm = null, vbytes = null;
  if (data.videoId) {
    // video đã tải thẳng lên Drive -> kiểm tra ở dưới
  } else if (typeof data.video === 'string' && data.video) {
    vm = /^data:(video\/(?:mp4|webm|quicktime|x-m4v|3gpp));base64,([A-Za-z0-9+/=]+)$/.exec(data.video);
    if (!vm) return json_({ ok: false, error: 'Định dạng video chưa hỗ trợ.' });
    try { vbytes = Utilities.base64Decode(vm[2]); } catch (e) { return json_({ ok: false, error: 'Video không hợp lệ.' }); }
    if (vbytes.length > MAX_VIDEO_BYTES) return json_({ ok: false, error: 'Video quá lớn, bạn quay ngắn hơn nhé.' });
  }

  const lock = LockService.getScriptLock();
  try {
    const folderId = PropertiesService.getScriptProperties().getProperty('checkinFolderId');
    if (!folderId) throw new Error('Chưa chạy setupCheckin.');
    const ext = m[1] === 'image/png' ? 'png' : m[1] === 'image/webp' ? 'webp' : 'jpg';
    const stamp = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyyMMdd-HHmmss');
    const base = stamp + '-' + name.replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 40);
    const folder = DriveApp.getFolderById(folderId);
    const file = folder.createFile(Utilities.newBlob(bytes, m[1], base + (vm || data.videoId ? '-bia.' : '.') + ext));
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); // để trang cưới hiện được ảnh
    file.setDescription(caption);
    let vfile = null;
    if (data.videoId) {
      vfile = uploadedVideo_(data.videoId, folderId);
      if (!vfile) { file.setTrashed(true); return json_({ ok: false, error: 'Không tìm thấy video vừa tải lên, bạn thử lại nhé.' }); }
    } else if (vm) {
      vfile = folder.createFile(Utilities.newBlob(vbytes, vm[1], base + '.' + VIDEO_TYPES[vm[1]]));
    }
    if (vfile) {
      vfile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      vfile.setDescription(caption);
    }

    lock.waitLock(10000);
    const sheet = checkinSheet_();
    const row = lastDataRowOf_(sheet, CHECKIN_HEADERS.length - 1) + 1;
    if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
    sheet.getRange(row, 6).setDataValidation(checkboxRule_());
    sheet.getRange(row, 1).setNumberFormat('dd/MM/yyyy HH:mm:ss');
    const t = new Date();
    sheet.getRange(row, 1, 1, VIDEO_COL)
      .setValues([[t, literal_(name), literal_(caption), (vfile || file).getUrl(), file.getId(), true, vfile ? vfile.getId() : '']]);
    if (vfile) videoHeader_(sheet);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('get:checkins');
    const out = {
      t: t.toISOString(), name, caption, id: file.getId(),
      src: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(file.getId()) + '&sz=w1000',
    };
    if (vfile) out.video = vfile.getId();
    return json_({ ok: true, checkin: out });
  } catch (error) {
    console.error(error);
    return json_({ ok: false, error: 'Không thể lưu lúc này, bạn thử lại nhé.' });
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}

function videoHeader_(sheet) {
  const cell = sheet.getRange(1, VIDEO_COL);
  if (cell.getValue() !== 'Video ID') cell.setValue('Video ID').setBackground('#7a1420').setFontColor('#ffffff').setFontWeight('bold');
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
