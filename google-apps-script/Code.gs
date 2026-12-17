/**
 * 學生離校通報系統 — Google Apps Script 後端
 * ============================================================
 * 資料儲存：本 Apps Script 所綁定的 Google 試算表（容器綁定腳本）
 *   - 學生名冊：班級 / 座號 / 學生姓名
 *   - 教師名冊：教師學習帳號代碼 / 教師姓名 / 權限（admin 或 teacher）
 *   - 離校紀錄：通報編號 / 通報時間 / 班級 / 座號 / 學生姓名 / 離校原因 /
 *               其他說明 / 通報人員 / 返校狀態 / 返校時間 / 返校登記人員
 *   - 系統設定：項目 / 值
 *
 * API：前端以 POST 傳送 JSON { action: '...', ...參數 }
 *      回傳 JSON { ok: true, data: ... } 或 { ok: false, error: '訊息' }
 *      doGet 僅供健康檢查，不提供任何名冊或紀錄資料。
 *
 * 時區：一律 Asia/Taipei。setup() 會嘗試把試算表時區設為 Asia/Taipei，
 *       所有時間字串皆以 Utilities.formatDate(..., 'Asia/Taipei', ...) 產生。
 *
 * 安全原則：名冊與教師代碼只存在試算表與本後端，公開前端不含任何名冊；
 *           學生與教師身分一律在後端重新驗證，不信任前端傳來的姓名。
 */

// ============================================================
// 純邏輯區（不依賴 Apps Script 全域物件，可由 node 測試抽取驗證）
// === PURE LOGIC START ===
// ============================================================

/** 離校原因（固定四種，順序即儀表板 byReason 的顯示順序） */
var REASONS = ['家長帶回', '今日請假', '生病', '其他'];

/** 返校狀態 */
var STATUS_NOT_RETURNED = '尚未返校';
var STATUS_RETURNED = '已返校';

/** 全形數字轉半形，並去除所有空白 */
function normalizeText_(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[０-９]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
    })
    .replace(/\s+/g, '');
}

/** 班級正規化：去空白、全形數字轉半形（例：「 一年 一班 」→「一年一班」） */
function normalizeClassName_(value) {
  return normalizeText_(value);
}

/**
 * 座號正規化：以數字比對。
 * 5、'5'、'05'、'5號'、5.0 都視為座號 5；無法解析為數字時回傳去空白字串。
 */
function normalizeSeatNo_(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Math.round(value);
  var text = normalizeText_(value);
  var match = text.match(/\d+/);
  if (match) return parseInt(match[0], 10);
  return text;
}

/** 學生唯一鍵：班級 + 座號（已正規化） */
function studentKey_(className, seatNo) {
  return normalizeClassName_(className) + '|' + normalizeSeatNo_(seatNo);
}

/** 教師代碼正規化：去空白、英文字母轉大寫後比對 */
function normalizeTeacherCode_(value) {
  return normalizeText_(value).toUpperCase();
}

/** 權限正規化：'admin' 或 '管理員' → 'admin'，其餘 → 'teacher' */
function normalizeRole_(value) {
  var role = normalizeText_(value).toLowerCase();
  if (role === 'admin' || role === '管理員') return 'admin';
  return 'teacher';
}

var CHINESE_NUMERALS_ = {
  '零': 0, '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4, '五': 5,
  '六': 6, '七': 7, '八': 8, '九': 9, '十': 10
};

/** 解析中文數字（支援一～九十九的常見寫法，如「十二」「二十三」），失敗回傳 null */
function parseChineseNumber_(text) {
  if (!text) return null;
  if (text.length === 1 && CHINESE_NUMERALS_[text] !== undefined) {
    return CHINESE_NUMERALS_[text];
  }
  var tenIndex = text.indexOf('十');
  if (tenIndex >= 0) {
    var tensPart = text.substring(0, tenIndex);
    var onesPart = text.substring(tenIndex + 1);
    var tens = tensPart === '' ? 1 : CHINESE_NUMERALS_[tensPart];
    var ones = onesPart === '' ? 0 : CHINESE_NUMERALS_[onesPart];
    if (tens === undefined || ones === undefined) return null;
    return tens * 10 + ones;
  }
  return null;
}

/**
 * 班級排序鍵 [年級, 班級序號]，支援常見寫法：
 * 「一年一班」「六年十二班」「1年1班」「1-1」「101」（年級1、1班）「612」（年級6、12班）
 * 無法解析時回傳 [999, 999]，排在最後再以班級名稱排序。
 */
function classOrderKey_(className) {
  var name = normalizeClassName_(className);
  var m = name.match(/^(\d+)[年\-](\d+)/);
  if (m) return [parseInt(m[1], 10), parseInt(m[2], 10)];
  m = name.match(/^([一二兩三四五六七八九十]+)年([一二兩三四五六七八九十]+)班/);
  if (m) {
    var grade = parseChineseNumber_(m[1]);
    var cls = parseChineseNumber_(m[2]);
    if (grade !== null && cls !== null) return [grade, cls];
  }
  m = name.match(/^(\d)(\d{2})$/);
  if (m) return [parseInt(m[1], 10), parseInt(m[2], 10)];
  m = name.match(/(\d+)/);
  if (m) return [999, parseInt(m[1], 10)];
  return [999, 999];
}

/** 班級比較：先年級、再班級序號、最後班級名稱 */
function compareClassNames_(a, b) {
  var ka = classOrderKey_(a);
  var kb = classOrderKey_(b);
  if (ka[0] !== kb[0]) return ka[0] - kb[0];
  if (ka[1] !== kb[1]) return ka[1] - kb[1];
  return String(a).localeCompare(String(b), 'zh-Hant');
}

/** 產生通報編號：yyyyMMdd-序號（序號至少三位，例：20261217-001） */
function makeRecordId_(dateStr, seq) {
  var seqText = String(seq);
  while (seqText.length < 3) seqText = '0' + seqText;
  return dateStr + '-' + seqText;
}

/** 建立一筆離校紀錄物件（返校狀態固定為「尚未返校」） */
function buildCheckoutRecord_(fields) {
  // 同時提供前端使用的欄位名（id/time/teacherName/status/returnTeacher）
  // 與語意明確的欄位名（recordId/checkoutTime/reportedBy/returnStatus/returnRegisteredBy）
  return {
    id: fields.recordId,
    recordId: fields.recordId,
    time: fields.checkoutTime,
    checkoutTime: fields.checkoutTime,
    className: normalizeClassName_(fields.className),
    seatNo: normalizeSeatNo_(fields.seatNo),
    name: fields.name,
    reason: fields.reason,
    otherReason: fields.otherReason || '',
    teacherName: fields.reportedBy,
    reportedBy: fields.reportedBy,
    status: STATUS_NOT_RETURNED,
    returnStatus: STATUS_NOT_RETURNED,
    returnTime: '',
    returnTeacher: '',
    returnRegisteredBy: ''
  };
}

/**
 * 將指定事件登記返校（回傳更新後的新陣列，不修改原陣列）。
 * 多事件分別管理：只更新 recordId 相符的那一筆。
 * 查無編號或已返校時丟出 Error。
 */
function applyReturn_(records, recordId, teacherName, returnTime) {
  var found = false;
  var updated = records.map(function (record) {
    if (record.recordId !== recordId) return record;
    found = true;
    if (record.returnStatus === STATUS_RETURNED) {
      throw new Error('此紀錄已登記返校，請勿重複登記');
    }
    var copy = {};
    for (var key in record) copy[key] = record[key];
    copy.status = STATUS_RETURNED;
    copy.returnStatus = STATUS_RETURNED;
    copy.returnTime = returnTime;
    copy.returnTeacher = teacherName;
    copy.returnRegisteredBy = teacherName;
    return copy;
  });
  if (!found) throw new Error('查無此通報編號：' + recordId);
  return updated;
}

/**
 * 儀表板統計（純函式）。
 * records：今日離校紀錄陣列（物件欄位同 buildCheckoutRecord_ 的回傳）。
 * totalStudents：全校學生總人數（系統設定或學生名冊筆數，由呼叫端決定）。
 *
 * 口徑：
 *   totalReports  今日通報事件總數（同一學生多次通報各算一筆）
 *   uniqueLeft    今日曾離校的不重複學生數（班級+座號；重複通報不重複計）
 *   notReturned   目前在外學生數：今日紀錄中仍有「尚未返校」事件的不重複學生數
 *   returned      已全數返校學生數 = uniqueLeft - notReturned
 *                 （學生若有兩筆事件、一筆已返校一筆未返校，仍計入 notReturned）
 *   byClass       僅列今日有離校學生的班級，依年級、班級排序
 *   byReason      四種原因固定順序，計數為今日通報事件數（含 0）
 *   records       今日紀錄，最新在上
 */
function computeDashboard_(records, totalStudents) {
  var leftStudents = {};      // studentKey -> className
  var outStudents = {};       // studentKey -> className（仍有尚未返校事件）
  var reasonCounts = {};
  REASONS.forEach(function (reason) { reasonCounts[reason] = 0; });

  records.forEach(function (record) {
    var key = studentKey_(record.className, record.seatNo);
    leftStudents[key] = normalizeClassName_(record.className);
    if (record.returnStatus !== STATUS_RETURNED) {
      outStudents[key] = normalizeClassName_(record.className);
    }
    if (reasonCounts[record.reason] === undefined) reasonCounts[record.reason] = 0;
    reasonCounts[record.reason] += 1;
  });

  var uniqueLeft = Object.keys(leftStudents).length;
  var notReturned = Object.keys(outStudents).length;

  var byClassMap = {};
  Object.keys(leftStudents).forEach(function (key) {
    var className = leftStudents[key];
    if (!byClassMap[className]) {
      byClassMap[className] = { className: className, uniqueLeft: 0, notReturned: 0 };
    }
    byClassMap[className].uniqueLeft += 1;
  });
  Object.keys(outStudents).forEach(function (key) {
    var className = outStudents[key];
    if (byClassMap[className]) byClassMap[className].notReturned += 1;
  });
  var byClass = Object.keys(byClassMap)
    .map(function (className) { return byClassMap[className]; })
    .sort(function (a, b) { return compareClassNames_(a.className, b.className); });

  var byReason = REASONS.map(function (reason) {
    return { reason: reason, count: reasonCounts[reason] || 0 };
  });

  var sortedRecords = records.slice().sort(function (a, b) {
    if (a.checkoutTime !== b.checkoutTime) {
      return a.checkoutTime < b.checkoutTime ? 1 : -1;
    }
    if (a.recordId === b.recordId) return 0;
    return a.recordId < b.recordId ? 1 : -1;
  });

  return {
    stats: {
      totalStudents: totalStudents,
      uniqueLeft: uniqueLeft,
      notReturned: notReturned,
      returned: uniqueLeft - notReturned,
      totalReports: records.length
    },
    byClass: byClass,
    byReason: byReason,
    records: sortedRecords
  };
}

// === PURE LOGIC END ===
// ============================================================
// 以下為 Apps Script 專屬邏輯（試算表存取、路由、驗證）
// ============================================================

var TIME_ZONE = 'Asia/Taipei';

var SHEETS = {
  STUDENTS: '學生名冊',
  TEACHERS: '教師名冊',
  RECORDS: '離校紀錄',
  SETTINGS: '系統設定'
};

var HEADERS = {};
HEADERS[SHEETS.STUDENTS] = ['班級', '座號', '學生姓名'];
HEADERS[SHEETS.TEACHERS] = ['教師學習帳號代碼', '教師姓名', '權限'];
HEADERS[SHEETS.RECORDS] = [
  '通報編號', '通報時間', '班級', '座號', '學生姓名', '離校原因',
  '其他說明', '通報人員', '返校狀態', '返校時間', '返校登記人員'
];
HEADERS[SHEETS.SETTINGS] = ['項目', '值'];

// ------------------------------------------------------------
// 路由
// ------------------------------------------------------------

/** 健康檢查：確認 Web App 已部署成功，不回傳任何名冊或紀錄資料。 */
function doGet() {
  return jsonResponse_({
    ok: true,
    data: {
      service: 'event-checkout',
      status: 'ok',
      time: formatDateTime_(new Date())
    }
  });
}

/**
 * 主入口：POST body 為 JSON { action: '...', ...參數 }
 * 成功回傳 { ok: true, data: ... }，失敗回傳 { ok: false, error: '訊息' }。
 */
function doPost(e) {
  try {
    var payload = parsePayload_(e);
    var action = payload.action;
    var data;
    switch (action) {
      case 'lookupStudent':
        data = lookupStudent_(payload);
        break;
      case 'verifyTeacher':
        data = verifyTeacher_(payload.teacherCode);
        break;
      case 'submitCheckout':
        data = submitCheckout_(payload);
        break;
      case 'lookupOpenRecords':
        data = lookupOpenRecords_(payload);
        break;
      case 'submitReturn':
        data = submitReturn_(payload);
        break;
      case 'dashboardData':
        data = dashboardData_(payload);
        break;
      default:
        throw new Error('未知的 action：' + (action || '（未提供）'));
    }
    return jsonResponse_({ ok: true, data: data });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  }
}

function parsePayload_(e) {
  if (!e || !e.postData || !e.postData.contents) {
    throw new Error('缺少 POST 內容，請以 JSON 格式傳送 { action, ... }');
  }
  try {
    return JSON.parse(e.postData.contents);
  } catch (err) {
    throw new Error('POST 內容不是有效的 JSON');
  }
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ------------------------------------------------------------
// Actions
// ------------------------------------------------------------

/** lookupStudent { className, seatNo } → { className, seatNo, name }，查無回 error */
function lookupStudent_(payload) {
  var student = findStudent_(payload.className, payload.seatNo);
  if (!student) {
    throw new Error('查無此學生，請確認班級與座號是否正確');
  }
  return student;
}

/** verifyTeacher { teacherCode } → { teacherName, role }，代碼錯誤回 error */
function verifyTeacher_(teacherCode) {
  var teacher = findTeacher_(teacherCode);
  if (!teacher) {
    throw new Error('教師代碼錯誤，請重新輸入');
  }
  return { teacherName: teacher.teacherName, role: teacher.role };
}

/**
 * submitCheckout { className, seatNo, reason, otherReason, teacherCode }
 * 後端重新驗證學生與教師（不信任前端姓名），LockService 防併發，
 * 產生通報編號並寫入離校紀錄（返校狀態=尚未返校），回傳該筆紀錄。
 */
function submitCheckout_(payload) {
  var reason = normalizeText_(payload.reason);
  if (REASONS.indexOf(reason) < 0) {
    throw new Error('離校原因不正確，請選擇：' + REASONS.join('、'));
  }
  var otherReason = payload.otherReason ? String(payload.otherReason).trim() : '';
  if (reason === '其他' && !otherReason) {
    throw new Error('離校原因選擇「其他」時，請填寫其他說明');
  }
  if (otherReason.length > 200) {
    throw new Error('其他說明請勿超過 200 字');
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var student = findStudent_(payload.className, payload.seatNo);
    if (!student) {
      throw new Error('查無此學生，請確認班級與座號是否正確');
    }
    var teacher = findTeacher_(payload.teacherCode);
    if (!teacher) {
      throw new Error('教師代碼錯誤，請重新輸入');
    }

    var now = new Date();
    var record = buildCheckoutRecord_({
      recordId: nextRecordId_(now),
      checkoutTime: formatDateTime_(now),
      className: student.className,
      seatNo: student.seatNo,
      name: student.name,
      reason: reason,
      otherReason: otherReason,
      reportedBy: teacher.teacherName
    });

    getSheet_(SHEETS.RECORDS).appendRow([
      record.recordId,
      now, // 通報時間存 Date 物件，試算表時區應設為 Asia/Taipei
      record.className,
      record.seatNo,
      record.name,
      record.reason,
      record.otherReason,
      record.reportedBy,
      record.returnStatus,
      '',
      ''
    ]);

    return record;
  } finally {
    lock.releaseLock();
  }
}

/**
 * lookupOpenRecords { className, seatNo }
 * → { student: { className, seatNo, name }, openRecords: [尚未返校事件，最新在上] }
 * 不限今日：跨日未返校的事件也會列出，方便補登記返校。
 */
function lookupOpenRecords_(payload) {
  var student = findStudent_(payload.className, payload.seatNo);
  if (!student) {
    throw new Error('查無此學生，請確認班級與座號是否正確');
  }
  var key = studentKey_(student.className, student.seatNo);
  var openRecords = readAllRecords_()
    .filter(function (record) {
      return studentKey_(record.className, record.seatNo) === key &&
        record.returnStatus !== STATUS_RETURNED;
    })
    .sort(function (a, b) {
      if (a.checkoutTime !== b.checkoutTime) {
        return a.checkoutTime < b.checkoutTime ? 1 : -1;
      }
      return a.recordId < b.recordId ? 1 : -1;
    });
  return { student: student, openRecords: openRecords };
}

/**
 * submitReturn { recordId, teacherCode }
 * 驗證教師後，更新該事件的返校狀態、返校時間、返校登記人員，回傳更新後紀錄。
 * LockService 防併發；已返校的事件不可重複登記。
 */
function submitReturn_(payload) {
  var recordId = payload.recordId ? String(payload.recordId).trim() : '';
  if (!recordId) throw new Error('缺少通報編號 recordId');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var teacher = findTeacher_(payload.teacherCode);
    if (!teacher) {
      throw new Error('教師代碼錯誤，請重新輸入');
    }

    var sheet = getSheet_(SHEETS.RECORDS);
    var rows = readRows_(sheet);
    var target = null;
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i]['通報編號']).trim() === recordId) {
        target = rows[i];
        break;
      }
    }
    if (!target) throw new Error('查無此通報編號：' + recordId);
    if (normalizeText_(target['返校狀態']) === STATUS_RETURNED) {
      throw new Error('此紀錄已登記返校，請勿重複登記');
    }

    var now = new Date();
    var headerIndex = headerIndexMap_(sheet);
    var rowNumber = target._rowIndex;
    sheet.getRange(rowNumber, headerIndex['返校狀態']).setValue(STATUS_RETURNED);
    sheet.getRange(rowNumber, headerIndex['返校時間']).setValue(now);
    sheet.getRange(rowNumber, headerIndex['返校登記人員']).setValue(teacher.teacherName);

    var record = rowToRecord_(target);
    record.status = STATUS_RETURNED;
    record.returnStatus = STATUS_RETURNED;
    record.returnTime = formatDateTime_(now);
    record.returnTeacher = teacher.teacherName;
    record.returnRegisteredBy = teacher.teacherName;
    record.teacherName = teacher.teacherName;
    return record;
  } finally {
    lock.releaseLock();
  }
}

/**
 * dashboardData { adminCode }
 * 驗證教師名冊且權限欄為 admin 才回傳：
 * { stats, byClass, byReason, records }（統計與紀錄皆為今日，Asia/Taipei）
 */
function dashboardData_(payload) {
  var teacher = findTeacher_(payload.adminCode);
  if (!teacher || teacher.role !== 'admin') {
    throw new Error('權限不足：儀表板僅限管理員（權限欄為 admin）查看');
  }
  var todayStr = Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
  var todayRecords = readAllRecords_().filter(function (record) {
    return record.checkoutTime.substring(0, 10) === todayStr;
  });
  return computeDashboard_(todayRecords, totalStudents_());
}

// ------------------------------------------------------------
// 名冊查詢與系統設定
// ------------------------------------------------------------

function findStudent_(className, seatNo) {
  if (!normalizeClassName_(className) || normalizeSeatNo_(seatNo) === '') {
    throw new Error('請輸入班級與座號');
  }
  var key = studentKey_(className, seatNo);
  var rows = readRows_(getSheet_(SHEETS.STUDENTS));
  for (var i = 0; i < rows.length; i++) {
    if (studentKey_(rows[i]['班級'], rows[i]['座號']) === key) {
      return {
        className: normalizeClassName_(rows[i]['班級']),
        seatNo: normalizeSeatNo_(rows[i]['座號']),
        name: String(rows[i]['學生姓名'] || '').trim()
      };
    }
  }
  return null;
}

function findTeacher_(teacherCode) {
  var code = normalizeTeacherCode_(teacherCode);
  if (!code) throw new Error('請輸入教師代碼');
  var rows = readRows_(getSheet_(SHEETS.TEACHERS));
  for (var i = 0; i < rows.length; i++) {
    if (normalizeTeacherCode_(rows[i]['教師學習帳號代碼']) === code) {
      return {
        teacherName: String(rows[i]['教師姓名'] || '').trim(),
        role: normalizeRole_(rows[i]['權限'])
      };
    }
  }
  return null;
}

/**
 * 全校學生總人數：優先讀系統設定的「學生總人數」
 * （亦接受「全校學生總人數」或 totalStudents）；
 * 未設定、留空或為 0 時，改以學生名冊筆數計算。
 */
function totalStudents_() {
  var settings = readSettings_();
  var keys = ['學生總人數', '全校學生總人數', 'totalStudents'];
  for (var i = 0; i < keys.length; i++) {
    var value = parseInt(settings[keys[i]], 10);
    if (!isNaN(value) && value > 0) return value;
  }
  return readRows_(getSheet_(SHEETS.STUDENTS)).filter(function (row) {
    return normalizeClassName_(row['班級']) !== '' &&
      normalizeSeatNo_(row['座號']) !== '';
  }).length;
}

function readSettings_() {
  var settings = {};
  readRows_(getSheet_(SHEETS.SETTINGS)).forEach(function (row) {
    var key = String(row['項目'] || '').trim();
    if (key) settings[key] = row['值'];
  });
  return settings;
}

// ------------------------------------------------------------
// 試算表存取工具
// ------------------------------------------------------------

function getSpreadsheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('找不到綁定的試算表：本腳本必須從 Google 試算表的「擴充功能 → Apps Script」建立');
  }
  return ss;
}

function getSheet_(name) {
  var sheet = getSpreadsheet_().getSheetByName(name);
  if (!sheet) {
    throw new Error('找不到工作表「' + name + '」，請先在 Apps Script 執行 setup()');
  }
  return sheet;
}

/** 讀取工作表所有資料列，回傳以表頭為鍵的物件陣列（附 _rowIndex 為試算表列號） */
function readRows_(sheet) {
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = { _rowIndex: r + 1 };
    var hasValue = false;
    for (var c = 0; c < headers.length; c++) {
      row[headers[c]] = values[r][c];
      if (values[r][c] !== '' && values[r][c] !== null) hasValue = true;
    }
    if (hasValue) rows.push(row);
  }
  return rows;
}

/** 表頭名稱 → 欄位序號（1 起算） */
function headerIndexMap_(sheet) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var map = {};
  headers.forEach(function (h, i) { map[String(h).trim()] = i + 1; });
  return map;
}

/** 離校紀錄列 → 前端紀錄物件 */
function rowToRecord_(row) {
  var recordId = String(row['通報編號'] || '').trim();
  var checkoutTime = formatCellDateTime_(row['通報時間']);
  var reportedBy = String(row['通報人員'] || '').trim();
  var returnStatus = normalizeText_(row['返校狀態']) || STATUS_NOT_RETURNED;
  var returnRegisteredBy = String(row['返校登記人員'] || '').trim();
  return {
    id: recordId,
    recordId: recordId,
    time: checkoutTime,
    checkoutTime: checkoutTime,
    className: normalizeClassName_(row['班級']),
    seatNo: normalizeSeatNo_(row['座號']),
    name: String(row['學生姓名'] || '').trim(),
    reason: normalizeText_(row['離校原因']),
    otherReason: String(row['其他說明'] || '').trim(),
    teacherName: reportedBy,
    reportedBy: reportedBy,
    status: returnStatus,
    returnStatus: returnStatus,
    returnTime: formatCellDateTime_(row['返校時間']),
    returnTeacher: returnRegisteredBy,
    returnRegisteredBy: returnRegisteredBy
  };
}

function readAllRecords_() {
  return readRows_(getSheet_(SHEETS.RECORDS)).map(rowToRecord_);
}

/**
 * 產生下一個通報編號（yyyyMMdd-序號）。
 * 序號為今日既有紀錄數 +1，若編號已存在則遞增直到不衝突。
 * 呼叫端必須已持有 LockService 鎖，避免併發重號。
 */
function nextRecordId_(now) {
  var dateStr = Utilities.formatDate(now, TIME_ZONE, 'yyyyMMdd');
  var existing = {};
  var todayCount = 0;
  readAllRecords_().forEach(function (record) {
    existing[record.recordId] = true;
    if (record.recordId.indexOf(dateStr + '-') === 0) todayCount += 1;
  });
  var seq = todayCount + 1;
  var recordId = makeRecordId_(dateStr, seq);
  while (existing[recordId]) {
    seq += 1;
    recordId = makeRecordId_(dateStr, seq);
  }
  return recordId;
}

// ------------------------------------------------------------
// 時間格式（Asia/Taipei）
// ------------------------------------------------------------

function formatDateTime_(date) {
  return Utilities.formatDate(date, TIME_ZONE, 'yyyy-MM-dd HH:mm:ss');
}

/** 試算表儲存格時間（Date 或字串）→ 'yyyy-MM-dd HH:mm:ss'（Asia/Taipei），空值回 '' */
function formatCellDateTime_(value) {
  if (value === null || value === undefined || value === '') return '';
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return formatDateTime_(value);
  }
  var text = String(value).trim();
  var parsed = new Date(text.replace(' ', 'T'));
  if (!isNaN(parsed.getTime()) && /^\d{4}-\d{2}-\d{2}/.test(text)) {
    // 已是 yyyy-MM-dd 開頭的字串：正規化為 yyyy-MM-dd HH:mm:ss 後直接使用
    var m = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/);
    if (m) return m[1] + ' ' + (m[2].length === 5 ? m[2] + ':00' : m[2]);
    return text.substring(0, 10) + ' 00:00:00';
  }
  return text;
}

// ------------------------------------------------------------
// 初始化：建立工作表與表頭、範例系統設定
// ------------------------------------------------------------

/**
 * 首次部署時在 Apps Script 編輯器手動執行一次。
 * - 建立四張工作表與表頭（已存在的工作表不覆寫資料，僅補齊表頭列）
 * - 寫入範例系統設定（僅在系統設定為空時）
 * - 嘗試將試算表時區設為 Asia/Taipei（亦可於「檔案 → 設定」手動確認）
 */
function setup() {
  var ss = getSpreadsheet_();
  try {
    ss.setSpreadsheetTimeZone(TIME_ZONE);
  } catch (err) {
    Logger.log('無法自動設定試算表時區，請於「檔案 → 設定」手動設為 Asia/Taipei：' + err.message);
  }

  Object.keys(SHEETS).forEach(function (key) {
    var name = SHEETS[key];
    var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    var headers = HEADERS[name];
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  });

  var settingsSheet = ss.getSheetByName(SHEETS.SETTINGS);
  if (settingsSheet.getLastRow() < 2) {
    settingsSheet.getRange(2, 1, 3, 2).setValues([
      ['學校名稱', '（請填寫學校名稱）'],
      ['學生總人數', 0], // 0 或留空 = 自動以學生名冊筆數計算；填正整數則以該值為準
      ['時區', TIME_ZONE]
    ]);
  }

  Logger.log('setup() 完成：已建立工作表 ' +
    Object.keys(SHEETS).map(function (k) { return SHEETS[k]; }).join('、') +
    '。請接著填入學生名冊與教師名冊，再部署為 Web App。');
}
