/**
 * Solar People — ระบบลงทะเบียนเข้างาน (Backend API)
 *
 * Frontend (GitHub Pages) เรียก API นี้ผ่าน Web App URL
 *   GET  ?action=list                    → รายชื่อบริษัท + สรุป (ไม่ต้องล็อกอิน)
 *   POST {action:'login', username}      → รับ token
 *   POST {action:'checkin', token, id, count}
 *   POST {action:'undo', token, id}
 *   POST {action:'register', code, id, name, position, email, phone}  ผู้เข้างานลงทะเบียนเอง (ไม่ต้องล็อกอิน)
 *   POST {action:'users' | 'addUser' | 'updateUser' | 'deleteUser', token, ...}  (แอดมินเท่านั้น)
 *
 * ครั้งแรก: รันฟังก์ชัน setup() ใน editor หนึ่งครั้ง เพื่อสร้าง Google Sheet และอนุญาตสิทธิ์
 */

const SHEET = {
  COMPANIES: 'Companies', USERS: 'Users', LOG: 'Log', REG: 'Registrations', OFF: 'นอกรายชื่อ',
  DISTRICTS: 'Districts', EVENTS: 'Events', CHECKINS: 'Checkins',
};
const BUILD = 'events-1'; // ใช้ตรวจว่า deployment ใหม่ใช้งานครบทุกเครื่องแล้ว (?action=ping)
const TZ = 'Asia/Bangkok';

/**
 * แท็บ Companies เป็น "รายชื่อหลัก" ที่ทุกเขตใช้ร่วมกัน (ใช้แค่คอลัมน์ A–C)
 * คอลัมน์ E–H (สถานะ/จำนวน/เวลา/ผู้บันทึก) เป็นข้อมูลรุ่นเก่า ระบบใหม่ไม่เขียนแล้ว — ย้ายไปแท็บ Checkins โดย migrateToEvents()
 */
const COMPANY_HEADERS = ['PEA No.', 'ชื่อบริษัท', 'เลขที่ มท.', 'ลงวันที่', 'สถานะ', 'จำนวนคน', 'เวลาเข้างาน', 'ผู้บันทึก'];
const C = { ID: 0, NAME: 1, MT: 2, DATE: 3, STATUS: 4, COUNT: 5, TIME: 6, BY: 7 };

/** Role: admin / staff — คอลัมน์ "เขต": ALL (ทุกเขต) หรือรหัสเขตคั่นด้วย , เช่น D01,D03 */
const USER_HEADERS = ['Username', 'ชื่อที่แสดง', 'Role', 'Active', 'สร้างเมื่อ', 'รหัสผ่าน', 'เขต'];
const U = { USERNAME: 0, NAME: 1, ROLE: 2, ACTIVE: 3, CREATED: 4, PASS: 5, DISTRICTS: 6 };

const LOG_HEADERS = ['เวลา', 'Action', 'CompanyID', 'ชื่อบริษัท', 'จำนวนคน', 'ผู้ทำรายการ', 'EventID'];

/** เขต: [รหัส, ชื่อ] — กฟต./กฟฉ./กฟก./กฟน. ภาคละ 3 เขต + สำนักงานใหญ่ (แก้ชื่อได้ในแท็บ Districts ภายหลัง) */
const DISTRICT_HEADERS = ['รหัสเขต', 'ชื่อเขต'];
const DISTRICT_LIST = [
  ['D01', 'กฟต.1'], ['D02', 'กฟต.2'], ['D03', 'กฟต.3'],
  ['D04', 'กฟฉ.1'], ['D05', 'กฟฉ.2'], ['D06', 'กฟฉ.3'],
  ['D07', 'กฟก.1'], ['D08', 'กฟก.2'], ['D09', 'กฟก.3'],
  ['D10', 'กฟน.1'], ['D11', 'กฟน.2'], ['D12', 'กฟน.3'],
  ['HQ', 'สนญ.'],
];

/** รอบงาน = เขต + วันที่ (1 เขตมี 1 รอบต่อวัน) ข้อมูลเช็คอิน/ผู้ลงทะเบียน/Log ผูกกับ EventID */
const EVENT_HEADERS = ['EventID', 'รหัสเขต', 'วันที่', 'รหัสงาน (QR)', 'สถานะ', 'สร้างโดย', 'สร้างเมื่อ'];
const E = { ID: 0, DIST: 1, DATE: 2, CODE: 3, STATUS: 4, BY: 5, CREATED: 6 };
const EV_OPEN = 'open';
const EV_CLOSED = 'closed';

/** บริษัทที่เจ้าหน้าที่เช็คอินให้ในแต่ละรอบ (1 แถว = 1 บริษัท 1 รอบ) */
const CHECKIN_HEADERS = ['EventID', 'PEA No.', 'ชื่อบริษัท', 'จำนวนคน', 'เวลาเข้างาน', 'ผู้บันทึก'];
const K = { EID: 0, ID: 1, NAME: 2, COUNT: 3, TIME: 4, BY: 5 };

/** ผู้เข้างานที่ลงทะเบียนเอง (1 แถว = 1 คน, เพิ่มต่อท้ายอย่างเดียว ไม่ต้องใช้ lock) */
const REG_HEADERS = ['เวลา', 'PEA No.', 'ชื่อบริษัท', 'ชื่อ-สกุล', 'ตำแหน่ง', 'อีเมล', 'เบอร์โทร', 'ช่องทาง', 'EventID'];
const R = { TIME: 0, ID: 1, COMPANY: 2, NAME: 3, POSITION: 4, EMAIL: 5, PHONE: 6, CHANNEL: 7, EID: 8 };
const SELF_LABEL = 'ลงทะเบียนเอง'; // ช่องทาง: ผู้เข้างานสแกน QR เอง
const STAFF_CHANNEL_PREFIX = 'เจ้าหน้าที่: '; // ช่องทาง: เจ้าหน้าที่กรอกแทน
const PERSON_LABEL = 'ลงทะเบียนรายคน';
const TEST_CHANNELS = ['TEST', 'LOADTEST'];

const STATUS_ARRIVED = 'มาแล้ว';
const SESSION_TTL_SEC = 6 * 60 * 60; // 6 ชั่วโมง (สูงสุดของ CacheService)
const USERNAME_RE = /^[A-Za-z0-9._-]{2,30}$/;
const SESSION_GEN = 'pw-1'; // เปลี่ยนค่านี้เมื่อต้องการบังคับให้ทุกคนล็อกอินใหม่
const PW_MIN = 6;
const PW_ROUNDS = 200;

/* ------------------------------------------------------------------ */
/* Setup                                                              */
/* ------------------------------------------------------------------ */

/** Google Sheet ที่ใช้เป็นฐานข้อมูล ("Solar People - ลงทะเบียนเข้างาน" ใน Drive ของเจ้าของสคริปต์) */
const TARGET_SPREADSHEET_ID = '1NKj9w01h5orGZ52fBKlm7zbon1O0fjLZgVklt_FUQ4E';

/**
 * เชื่อมระบบเข้ากับ Sheet ตาม TARGET_SPREADSHEET_ID แล้วสร้างแท็บ/ใส่รายชื่อให้
 * (รันใน editor หนึ่งครั้ง — ไม่ลบข้อมูลเดิมในแท็บอื่นของ Sheet)
 */
function connectSheet() {
  const ss = SpreadsheetApp.openById(TARGET_SPREADSHEET_ID); // ถ้าไม่มีสิทธิ์แก้ไข จะ error ตรงนี้
  PropertiesService.getScriptProperties().setProperty('SPREADSHEET_ID', ss.getId());
  return setup();
}

/**
 * ตั้งค่าโปรเจกต์ Apps Script ใหม่ในคราวเดียว (รันใน editor หนึ่งครั้ง):
 * 1) เชื่อม Sheet เดิม (ข้อมูลเดิมอยู่ครบ)  2) สร้างรหัสผ่านให้บัญชีที่ยังไม่มี แล้วแสดงใน Execution log
 */
function setupNewProject() {
  const url = connectSheet();
  Logger.log('เชื่อม Sheet แล้ว: ' + url);
  initPasswords();
}

function setup() {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  const existingId = props.getProperty('SPREADSHEET_ID');
  if (existingId) {
    try { ss = SpreadsheetApp.openById(existingId); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('Solar People - ลงทะเบียนเข้างาน');
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  ss.setSpreadsheetTimeZone('Asia/Bangkok');

  const companies = ensureSheet_(ss, SHEET.COMPANIES, COMPANY_HEADERS);
  companies.getRange('A:D').setNumberFormat('@');
  companies.getRange('F:F').setNumberFormat('0');
  companies.getRange('G:G').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  // นำเข้ารายชื่อจากไฟล์ Excel (ชีต 20k_N) เฉพาะตอนที่ยังไม่มีข้อมูล
  if (companies.getLastRow() < 2 && typeof SEED_COMPANIES !== 'undefined' && SEED_COMPANIES.length) {
    companies.getRange(2, 1, SEED_COMPANIES.length, 4).setValues(SEED_COMPANIES);
    Logger.log('นำเข้ารายชื่อบริษัท ' + SEED_COMPANIES.length + ' รายการ');
  }
  companies.getRange('E2:E').setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList([STATUS_ARRIVED], true).setAllowInvalid(true).build()
  );
  companies.setColumnWidth(C.NAME + 1, 320);

  const users = ensureSheet_(ss, SHEET.USERS, USER_HEADERS);
  if (users.getLastRow() < 2) {
    // สร้างแอดมินคนแรกด้วยชื่อสุ่ม (repo เป็นสาธารณะ จึงไม่ใส่ชื่อผู้ใช้ตายตัวในโค้ด)
    const adminName = 'admin' + Utilities.getUuid().replace(/-/g, '').slice(0, 4);
    users.getRange(2, 1, 1, USER_HEADERS.length).setValues([[adminName, 'ผู้ดูแลระบบ', 'admin', true, new Date(), '', 'ALL']]);
    Logger.log('สร้างผู้ใช้แอดมิน: ' + adminName + ' — รัน initPasswords() เพื่อสร้างรหัสผ่าน');
  }
  users.getRange('D2:D').insertCheckboxes();

  const log = ensureSheet_(ss, SHEET.LOG, LOG_HEADERS);
  log.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');

  regSheet_();
  ensureSchema_(ss);

  // ลบแท็บว่างที่ Google สร้างให้อัตโนมัติ (เฉพาะกรณีว่างจริง ๆ)
  const defaultSheet = ss.getSheetByName('Sheet1') || ss.getSheetByName('ชีต1');
  if (defaultSheet && ss.getSheets().length > 1 && defaultSheet.getLastRow() === 0 && defaultSheet.getLastColumn() === 0) {
    ss.deleteSheet(defaultSheet);
  }

  Logger.log('✅ Spreadsheet พร้อมใช้งาน: ' + ss.getUrl());
  return ss.getUrl();
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  const first = sh.getRange(1, 1, 1, headers.length);
  if (first.getValues()[0].join('') === '') first.setValues([headers]);
  first.setFontWeight('bold').setBackground('#1f3b57').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  return sh;
}

/** แท็บที่ระบบหลายเขตเพิ่มเข้ามา + คอลัมน์ใหม่ของแท็บเดิม (รันซ้ำได้ ไม่ลบข้อมูล) */
function ensureSchema_(ss) {
  // คอลัมน์ใหม่ในแท็บเดิม: ใส่หัวคอลัมน์ (ถ้ายังไม่มี) ให้ตรงตำแหน่ง
  [[SHEET.USERS, USER_HEADERS], [SHEET.LOG, LOG_HEADERS], [SHEET.REG, REG_HEADERS]].forEach((x) => {
    const sh = ss.getSheetByName(x[0]);
    if (!sh) return;
    const headers = x[1];
    const cur = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    headers.forEach((h, i) => {
      if (String(cur[i] || '') === '') {
        if (sh.getMaxColumns() <= i) sh.insertColumnsAfter(sh.getMaxColumns(), i + 1 - sh.getMaxColumns());
        sh.getRange(1, i + 1).setValue(h).setFontWeight('bold').setBackground('#1f3b57').setFontColor('#ffffff');
      }
    });
  });
  const reg = ss.getSheetByName(SHEET.REG);
  if (reg) reg.getRange('I:I').setNumberFormat('@');
  const log = ss.getSheetByName(SHEET.LOG);
  if (log) log.getRange('G:G').setNumberFormat('@');
  const usersSh = ss.getSheetByName(SHEET.USERS);
  if (usersSh) usersSh.getRange('G:G').setNumberFormat('@');

  const dist = ensureSheet_(ss, SHEET.DISTRICTS, DISTRICT_HEADERS);
  dist.getRange('A:B').setNumberFormat('@');
  if (dist.getLastRow() < 2) {
    dist.getRange(2, 1, DISTRICT_LIST.length, 2).setValues(DISTRICT_LIST);
  }
  dist.setColumnWidth(2, 220);

  const ev = ensureSheet_(ss, SHEET.EVENTS, EVENT_HEADERS);
  ev.getRange('A:D').setNumberFormat('@');
  ev.getRange('G:G').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  ev.setColumnWidth(1, 150);

  const ck = ensureSheet_(ss, SHEET.CHECKINS, CHECKIN_HEADERS);
  ck.getRange('A:C').setNumberFormat('@');
  ck.getRange('D:D').setNumberFormat('0');
  ck.getRange('E:E').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  ck.setColumnWidth(1, 150);
  ck.setColumnWidth(3, 320);
}

/**
 * รันใน Apps Script editor หนึ่งครั้ง หลัง clasp push: ย้ายข้อมูลรุ่นเดียวงานให้เป็นรอบงานแรกของระบบหลายเขต
 * - สร้างแท็บ Districts (12 เขต) / Events / Checkins และคอลัมน์ใหม่ (Users: เขต, Registrations/Log: EventID)
 * - ผู้ใช้เดิมทุกคนได้สิทธิ์ "ALL" (ทุกเขต) เพื่อไม่ให้ล็อกอินไม่ได้ — แก้เป็นเขตเฉพาะภายหลังที่หน้าจัดการผู้ใช้
 * - บริษัทที่ "มาแล้ว" ในแท็บ Companies → แท็บ Checkins ของรอบงานแรก; ผู้ลงทะเบียน/Log เดิม → ใส่ EventID เดียวกัน
 * - ไม่ลบข้อมูลเดิม (คอลัมน์ E–H ของ Companies ยังอยู่) และสำรองแท็บ Companies ไว้ก่อน
 * แก้ MIGRATE_DISTRICT / MIGRATE_DATE ด้านล่างให้ตรงกับเขตและวันที่ของงานที่ทำไปแล้ว (วันที่เว้นว่าง = ใช้วันที่ของข้อมูลแรกสุด)
 */
const MIGRATE_DISTRICT = 'HQ'; // สนญ.
const MIGRATE_DATE = ''; // รูปแบบ yyyy-MM-dd

function migrateToEvents() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('MIGRATED_EVENTS') === '1') { Logger.log('ย้ายข้อมูลไปแล้ว (ถ้าต้องการรันซ้ำ ให้ลบ Script property MIGRATED_EVENTS)'); return; }
  const ss = SpreadsheetApp.openById(props.getProperty('SPREADSHEET_ID'));
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureSchema_(ss);
    SS_CACHE_ = ss;
    if (!findDistrictRow_(MIGRATE_DISTRICT)) throw new Error('ไม่พบรหัสเขต ' + MIGRATE_DISTRICT + ' ในแท็บ Districts');

    const comp = ss.getSheetByName(SHEET.COMPANIES);
    const reg = ss.getSheetByName(SHEET.REG);
    const compLast = comp.getLastRow();
    const compVals = compLast < 2 ? [] : comp.getRange(2, 1, compLast - 1, COMPANY_HEADERS.length).getValues();
    const regLast = reg ? reg.getLastRow() : 0;
    const regVals = regLast < 2 ? [] : reg.getRange(2, 1, regLast - 1, REG_HEADERS.length).getValues();

    // วันที่ของรอบแรก = วันที่มีข้อมูลแรกสุด (เวลาไทย) ถ้าไม่ได้ระบุ
    let date = MIGRATE_DATE;
    if (!date) {
      const times = [];
      compVals.forEach((r) => { if (String(r[C.STATUS]).trim() === STATUS_ARRIVED && r[C.TIME] instanceof Date) times.push(r[C.TIME].getTime()); });
      regVals.forEach((r) => { if (r[R.TIME] instanceof Date) times.push(r[R.TIME].getTime()); });
      date = Utilities.formatDate(new Date(times.length ? Math.min.apply(null, times) : Date.now()), TZ, 'yyyy-MM-dd');
    }
    const eid = eventId_(MIGRATE_DISTRICT, date);

    // สำรองแท็บ Companies ก่อนย้าย
    const ts = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss');
    comp.copyTo(ss).setName('สำรอง_ก่อนย้ายเขต_' + ts);

    // รอบงานแรก (ใช้รหัสงานเดิม เพื่อให้ QR ที่พิมพ์ไว้ยังใช้ได้)
    const evSh = ss.getSheetByName(SHEET.EVENTS);
    if (!readEventsRaw_(evSh).some((e) => e.id === eid)) {
      appendEventRow_(evSh, [eid, MIGRATE_DISTRICT, date, props.getProperty('EVENT_CODE') || newEventCode_(), EV_OPEN, 'migrate', new Date()]);
    }

    // Companies (มาแล้ว) → Checkins
    const rows = [];
    compVals.forEach((r) => {
      if (String(r[C.STATUS]).trim() !== STATUS_ARRIVED) return;
      const id = String(r[C.ID]).trim();
      if (!id) return;
      rows.push([eid, id, String(r[C.NAME]).trim(), Number(r[C.COUNT]) || 0, r[C.TIME] instanceof Date ? r[C.TIME] : '', String(r[C.BY]).trim()]);
    });
    const ck = ss.getSheetByName(SHEET.CHECKINS);
    if (rows.length) {
      const start = ck.getLastRow() + 1;
      const need = start + rows.length - 1 - ck.getMaxRows();
      if (need > 0) ck.insertRowsAfter(ck.getMaxRows(), need);
      ck.getRange(start, 1, rows.length, CHECKIN_HEADERS.length).setValues(rows);
    }

    // Registrations / Log เดิม → ใส่ EventID
    if (regVals.length) {
      reg.getRange(2, R.EID + 1, regVals.length, 1).setValues(regVals.map((r) => [String(r[R.EID] || '') || eid]));
    }
    const log = ss.getSheetByName(SHEET.LOG);
    const logLast = log.getLastRow();
    if (logLast >= 2) {
      const cur = log.getRange(2, 7, logLast - 1, 1).getValues();
      log.getRange(2, 7, logLast - 1, 1).setValues(cur.map((r) => [String(r[0] || '') || eid]));
    }

    // ผู้ใช้เดิม → ทุกเขต
    const users = ss.getSheetByName(SHEET.USERS);
    const uLast = users.getLastRow();
    if (uLast >= 2) {
      const cur = users.getRange(2, U.DISTRICTS + 1, uLast - 1, 1).getValues();
      users.getRange(2, U.DISTRICTS + 1, uLast - 1, 1).setValues(cur.map((r) => [String(r[0] || '').trim() || 'ALL']));
    }

    // ข้อมูลที่ผ่านมาแล้ว: แยกเป็นรอบตามวันที่จริงของแต่ละรายการ (ถ้าไม่ได้กำหนด MIGRATE_DATE)
    if (!MIGRATE_DATE) {
      const g = regroupByDate_(ss);
      Logger.log('แยกตามวันที่: ' + g.events + ' รอบ, ย้ายรายการ ' + g.moved);
    }

    props.setProperty('MIGRATED_EVENTS', '1');
    CacheService.getScriptCache().removeAll(['users', 'events', 'districts', 'cidx']);
    SpreadsheetApp.flush();
    Logger.log('✅ ย้ายข้อมูลแล้ว: รอบงาน ' + eid + ' · บริษัทที่มาแล้ว ' + rows.length + ' · ผู้ลงทะเบียน ' + regVals.length + ' คน');
    Logger.log('แท็บสำรอง: สำรอง_ก่อนย้ายเขต_' + ts + ' — ต่อไป: clasp update-deployment');
  } finally {
    lock.releaseLock();
  }
}

/**
 * แยกข้อมูลของรอบที่ migrateToEvents() สร้างไว้ (ผู้สร้าง = migrate) ออกเป็นรอบตามวันที่จริงของแต่ละรายการ
 * (เช็คอิน/ผู้ลงทะเบียน/Log ใช้เวลาของรายการเอง ตามเวลาไทย) — รอบของวันที่ผ่านมาแล้วตั้งเป็น "ปิดแล้ว" (แอดมินยังเข้าดู/แก้ได้)
 * เรียกภายใน lock ของผู้เรียก — รันซ้ำได้ ไม่ทำอะไรถ้าแยกแล้ว
 */
function regroupByDate_(ss) {
  const evSh = ss.getSheetByName(SHEET.EVENTS);
  const last = evSh.getLastRow();
  if (last < 2) return { moved: 0, events: 0 };
  const evRows = evSh.getRange(2, 1, last - 1, EVENT_HEADERS.length).getValues();
  const legacy = {};
  evRows.forEach((r) => {
    if (String(r[E.BY]).trim() === 'migrate') {
      legacy[String(r[E.ID]).trim()] = { d: String(r[E.DIST]).trim().toUpperCase(), code: String(r[E.CODE]).trim().toUpperCase() };
    }
  });
  if (!Object.keys(legacy).length) return { moved: 0, events: 0 };
  const need = {}; // EventID ใหม่ → { d, date }
  const used = {}; // EventID ที่ยังมีรายการอ้างถึง
  let moved = 0;
  // create = true: วันที่ของรายการสร้างรอบใหม่ได้ (เช็คอิน/ผู้ลงทะเบียน) · false (Log): ใช้เฉพาะรอบที่มีข้อมูลจริงแล้ว วันอื่นปล่อยว่าง
  const remap = (sh, eidCol, timeCol, width, create) => {
    if (!sh) return;
    const lastR = sh.getLastRow();
    if (lastR < 2) return;
    const vals = sh.getRange(2, 1, lastR - 1, width).getValues();
    const col = vals.map((r) => {
      const cur = String(r[eidCol] || '').trim();
      const lg = legacy[cur];
      if (!lg) return [cur];
      const tm = r[timeCol];
      if (!(tm instanceof Date)) return create ? (used[cur] = true, [cur]) : [''];
      const date = Utilities.formatDate(tm, TZ, 'yyyy-MM-dd');
      const nid = eventId_(lg.d, date);
      if (!create) return [need[nid] ? nid : ''];
      need[nid] = { d: lg.d, date };
      used[nid] = true;
      if (nid !== cur) moved++;
      return [nid];
    });
    sh.getRange(2, eidCol + 1, col.length, 1).setValues(col);
  };
  remap(ss.getSheetByName(SHEET.CHECKINS), K.EID, K.TIME, CHECKIN_HEADERS.length, true);
  remap(ss.getSheetByName(SHEET.REG), R.EID, R.TIME, REG_HEADERS.length, true);
  remap(ss.getSheetByName(SHEET.LOG), 6, 0, LOG_HEADERS.length, false); // Log ไม่สร้างรอบ

  const rows = evRows.map((r) => { const x = r.slice(); x[E.DATE] = dateStr_(x[E.DATE]); return x; });
  const have = {};
  rows.forEach((r) => { have[String(r[E.ID]).trim()] = true; });
  const today = today_();
  Object.keys(need).forEach((nid) => {
    if (!have[nid]) rows.push([nid, need[nid].d, need[nid].date, newEventCode_(), need[nid].date < today ? EV_CLOSED : EV_OPEN, 'migrate', new Date()]);
  });
  const freedCodes = [];
  const kept = rows.filter((r) => {
    const id = String(r[E.ID]).trim();
    if (legacy[id] && !used[id]) { freedCodes.push(legacy[id].code); return false; }
    return true;
  });
  // รอบเดิมที่ถูกแยกจนว่าง: ให้รหัส QR เดิมไปอยู่รอบล่าสุด (QR ที่พิมพ์ไว้ยังใช้ได้ถ้าลิงก์ตรง)
  const newest = Object.keys(need).sort((a, b) => (need[a].date < need[b].date ? 1 : -1))[0];
  if (freedCodes.length && newest) kept.forEach((r) => { if (String(r[E.ID]).trim() === newest) r[E.CODE] = freedCodes[0]; });
  evSh.getRange(2, 1, last - 1, EVENT_HEADERS.length).clearContent();
  const range = evSh.getRange(2, 1, kept.length, EVENT_HEADERS.length);
  range.setNumberFormats(kept.map(() => ['@', '@', '@', '@', '@', '@', 'dd/MM/yyyy HH:mm:ss']));
  range.setValues(kept);
  CacheService.getScriptCache().removeAll(['events']);
  bumpListGen_();
  return { moved, events: Object.keys(need).length };
}

/** รันใน editor: ใช้เมื่อรัน migrateToEvents() ไปแล้วแต่ข้อมูลยังรวมอยู่ในรอบเดียว — แยกเป็นรอบตามวันที่จริง */
function regroupEventsByDate() {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(props.getProperty('SPREADSHEET_ID'));
  SS_CACHE_ = ss;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const g = regroupByDate_(ss);
    SpreadsheetApp.flush();
    Logger.log('✅ แยกข้อมูลเป็น ' + g.events + ' รอบตามวันที่ (ย้ายรายการ ' + g.moved + ')');
  } finally {
    lock.releaseLock();
  }
}

/**
 * รันใน editor หนึ่งครั้ง: ตั้งรายชื่อเขตตาม DISTRICT_LIST (เขียนทับแท็บ Districts) และย้ายรอบที่ได้จากการย้ายข้อมูลเดิม
 * (ผู้สร้าง = migrate) ไปเป็นของ MOVE_LEGACY_TO — รอบที่เจ้าหน้าที่เปิดเองผ่านหน้าเว็บไม่ถูกแตะ
 */
const MOVE_LEGACY_TO = 'HQ';

function setupDistricts() {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.openById(props.getProperty('SPREADSHEET_ID'));
  SS_CACHE_ = ss;
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    ensureSchema_(ss);
    const dist = ss.getSheetByName(SHEET.DISTRICTS);
    const last = dist.getLastRow();
    if (last >= 2) dist.getRange(2, 1, last - 1, 2).clearContent();
    dist.getRange(2, 1, DISTRICT_LIST.length, 2).setNumberFormat('@').setValues(DISTRICT_LIST);
    CacheService.getScriptCache().removeAll(['districts']);

    // รอบจากการย้ายข้อมูลเดิม → MOVE_LEGACY_TO
    const evSh = ss.getSheetByName(SHEET.EVENTS);
    const evLast = evSh.getLastRow();
    let moved = 0;
    if (evLast >= 2) {
      const rows = evSh.getRange(2, 1, evLast - 1, EVENT_HEADERS.length).getValues();
      const ids = {};
      rows.forEach((r) => { ids[String(r[E.ID]).trim()] = true; });
      rows.forEach((r, i) => {
        if (String(r[E.BY]).trim() !== 'migrate') return;
        const old = String(r[E.ID]).trim();
        const date = dateStr_(r[E.DATE]);
        const nid = eventId_(MOVE_LEGACY_TO, date);
        if (old === nid) return;
        if (ids[nid]) { Logger.log('ข้าม ' + old + ': มีรอบ ' + nid + ' อยู่แล้ว'); return; }
        evSh.getRange(i + 2, E.ID + 1, 1, 2).setNumberFormat('@').setValues([[nid, MOVE_LEGACY_TO]]);
        renameEid_(ss.getSheetByName(SHEET.CHECKINS), K.EID, old, nid);
        renameEid_(ss.getSheetByName(SHEET.REG), R.EID, old, nid);
        renameEid_(ss.getSheetByName(SHEET.LOG), 6, old, nid);
        ids[nid] = true;
        moved++;
      });
    }
    CacheService.getScriptCache().removeAll(['events']);
    bumpListGen_();
    SpreadsheetApp.flush();
    Logger.log('✅ ตั้งเขตแล้ว ' + DISTRICT_LIST.length + ' เขต · ย้ายรอบเดิมไป ' + MOVE_LEGACY_TO + ' จำนวน ' + moved + ' รอบ');
  } finally {
    lock.releaseLock();
  }
}

let SS_CACHE_ = null;
/** เปิด Spreadsheet ครั้งเดียวต่อ request */
function ss_() {
  if (SS_CACHE_) return SS_CACHE_;
  const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (!id) throw new AppError('NOT_SETUP', 'ระบบยังไม่ได้ตั้งค่า (ให้รัน setup() ใน Apps Script editor)');
  SS_CACHE_ = SpreadsheetApp.openById(id);
  return SS_CACHE_;
}

/* ------------------------------------------------------------------ */
/* HTTP entry points                                                  */
/* ------------------------------------------------------------------ */

function doGet(e) {
  const p = (e && e.parameter) || {};
  // GET ใช้ได้เฉพาะคำสั่งอ่านข้อมูลสาธารณะ (ที่เหลือต้อง POST เพื่อไม่ให้ token/รหัสผ่านไปอยู่ใน URL)
  const action = p.action || 'list';
  if (GET_ACTIONS.indexOf(action) < 0) return json_({ ok: false, code: 'BAD_ACTION', error: 'ไม่รู้จักคำสั่ง: ' + action });
  return handle_(Object.assign({}, p, { action }));
}

function doPost(e) {
  let body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, code: 'BAD_JSON', error: 'รูปแบบข้อมูลไม่ถูกต้อง' });
  }
  return handle_(body);
}

// GET ใช้เฉพาะ ping — ทุกอย่างที่เป็นข้อมูลของรอบงานต้องส่ง token ทาง POST (ข้อมูลแต่ละเขตไม่เปิดสาธารณะ)
const GET_ACTIONS = ['ping'];

const ROUTES = {
  login: (p) => login_(p),
  me: (p) => ({ user: auth_(p.token) }),
  // รอบงาน
  myEvents: (p) => myEvents_(p),
  allEvents: (p) => allEvents_(p),
  moveEvent: (p) => moveEvent_(p),
  deleteEvent: (p) => deleteEvent_(p),
  moveEntry: (p) => moveEntry_(p),
  createEvent: (p) => createEvent_(p),
  setEventStatus: (p) => setEventStatus_(p),
  getEventCode: (p) => { const a = eventAuth_(p, true); return { code: a.ev.code, event: evOut_(a.ev) }; },
  setEventCode: (p) => setEventCode_(p),
  regInit: (p) => regInit_(p),
  // ข้อมูลของรอบงาน (ต้องระบุ e = EventID)
  list: (p) => listCompanies_(p),
  checkin: (p) => checkin_(p),
  undo: (p) => undo_(p),
  setCount: (p) => setCount_(p),
  register: (p) => register_(p),
  staffRegister: (p) => staffRegister_(p),
  companyPeople: (p) => companyPeople_(p),
  exportPeople: (p) => exportPeople_(p),
  resetRegistrations: (p) => resetRegistrations_(p),
  removePerson: (p) => removePerson_(p),
  ping: () => ({ build: BUILD }),
  clearTest: (p) => {
    auth_(p.token, 'central');
    // ล้าง cache กันซ้ำของเบอร์ทดสอบที่ระบุ (เผื่อแถวทดสอบหายไปจาก Sheet แล้ว)
    if (Array.isArray(p.phones) && p.phones.length && p.e) {
      CacheService.getScriptCache().removeAll(p.phones.slice(0, 1000).map((x) => phoneKey_(p.e, x)));
    }
    return clearTestRegistrations();
  },
  users: (p) => listUsers_(p),
  addUser: (p) => addUser_(p),
  updateUser: (p) => updateUser_(p),
  deleteUser: (p) => deleteUser_(p),
  setPassword: (p) => setPassword_(p),
  changePassword: (p) => changePassword_(p),
};

function handle_(p) {
  try {
    const fn = ROUTES[p.action];
    if (!fn) throw new AppError('BAD_ACTION', 'ไม่รู้จักคำสั่ง: ' + p.action);
    const data = fn(p);
    // __raw = JSON ที่สร้างไว้แล้ว (เช่นรายชื่อบริษัทกว่า 1 MB) ส่งตรง ไม่ต้อง parse/stringify ซ้ำทุกคำขอ
    if (data && typeof data.__raw === 'string') {
      return ContentService.createTextOutput('{"ok":true,"data":' + data.__raw + '}').setMimeType(ContentService.MimeType.JSON);
    }
    return json_({ ok: true, data });
  } catch (err) {
    if (err instanceof AppError) return json_({ ok: false, code: err.code, error: err.message });
    console.error(err);
    // ไม่ส่งข้อความภายในของ Apps Script (ภาษาอังกฤษ) ไปให้ผู้ใช้
    if (/lock|timed? ?out|too many/i.test(String(err && err.message))) {
      return json_({ ok: false, code: 'BUSY', error: 'ระบบมีผู้ใช้งานพร้อมกันจำนวนมาก กรุณาลองอีกครั้ง' });
    }
    return json_({ ok: false, code: 'SERVER_ERROR', error: 'ระบบขัดข้องชั่วคราว กรุณาลองอีกครั้ง' });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

class AppError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ------------------------------------------------------------------ */
/* เขต / รอบงาน / สิทธิ์การเข้าถึง                                       */
/* ------------------------------------------------------------------ */

/** เปิดแท็บของระบบหลายเขต (ถ้ายังไม่มีแปลว่ายังไม่ได้รัน migrateToEvents()) */
function sheet_(name) {
  const sh = ss_().getSheetByName(name);
  if (!sh) throw new AppError('NOT_SETUP', 'ระบบยังไม่ได้ตั้งค่าแบบหลายเขต (ให้รัน migrateToEvents() ใน Apps Script editor)');
  return sh;
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');
}

function dateStr_(v) {
  return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v == null ? '' : v).trim();
}

function validDate_(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function eventId_(districtId, date) {
  return districtId + '-' + date.replace(/-/g, '');
}

function newEventCode_() {
  return Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
}

/* ---------- เขต ---------- */

function readDistricts_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('districts');
  if (hit) return JSON.parse(hit);
  const sh = sheet_(SHEET.DISTRICTS);
  const last = sh.getLastRow();
  const list = (last < 2 ? [] : sh.getRange(2, 1, last - 1, 2).getValues())
    .map((r) => ({ id: String(r[0]).trim().toUpperCase(), name: String(r[1]).trim() }))
    .filter((d) => d.id)
    .map((d) => ({ id: d.id, name: d.name || d.id }));
  cache.put('districts', JSON.stringify(list), 60);
  return list;
}

function findDistrictRow_(id) {
  const key = String(id || '').trim().toUpperCase();
  return readDistricts_().find((d) => d.id === key) || null;
}

function districtName_(id) {
  const d = findDistrictRow_(id);
  return d ? d.name : id;
}

/** ผู้ใช้เข้าถึงเขตนี้ได้ไหม (ALL = ทุกเขต) */
function canAccess_(user, districtId) {
  return user.districts.indexOf('ALL') >= 0 || user.districts.indexOf(districtId) >= 0;
}

/* ---------- รอบงาน ---------- */

function readEventsRaw_(sh) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, EVENT_HEADERS.length).getValues().map((r) => ({
    id: String(r[E.ID]).trim(),
    d: String(r[E.DIST]).trim().toUpperCase(),
    date: dateStr_(r[E.DATE]),
    code: String(r[E.CODE]).trim().toUpperCase(),
    status: String(r[E.STATUS]).trim().toLowerCase() === EV_CLOSED ? EV_CLOSED : EV_OPEN,
  })).filter((e) => e.id);
}

const EVENTS_TTL_SEC = 30;

function readEvents_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('events');
  if (hit) return JSON.parse(hit);
  const list = readEventsRaw_(sheet_(SHEET.EVENTS));
  cache.put('events', JSON.stringify(list), EVENTS_TTL_SEC);
  return list;
}

function invalidateEvents_() {
  CacheService.getScriptCache().remove('events');
}

function appendEventRow_(sh, row) {
  const r = sh.getLastRow() + 1;
  const need = r - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), need);
  const range = sh.getRange(r, 1, 1, EVENT_HEADERS.length);
  range.setNumberFormats([['@', '@', '@', '@', '@', '@', 'dd/MM/yyyy HH:mm:ss']]);
  range.setValues([row]);
}

function findEvent_(eid) {
  const key = String(eid || '').trim();
  const ev = key ? readEvents_().find((e) => e.id === key) : null;
  if (!ev) throw new AppError('NO_EVENT', 'ไม่พบรอบงานนี้ กรุณาเลือกเขตและวันที่ใหม่');
  return ev;
}

/** ข้อมูลรอบงานที่ส่งให้หน้าเว็บ (ไม่รวมรหัสงาน) */
function evOut_(ev) {
  return { id: ev.id, d: ev.d, dn: districtName_(ev.d), date: ev.date, status: ev.status };
}

/**
 * ตรวจ token + สิทธิ์เข้าถึงรอบงาน (p.e) ทุกครั้งที่ใช้ข้อมูลของรอบงาน — แยกข้อมูลระหว่างเขตที่ฝั่งเซิร์ฟเวอร์
 * needAdmin: ต้องเป็น admin (ของเขตนั้น) · opt.write: เจ้าหน้าที่เขียนข้อมูลในรอบที่ปิดแล้วไม่ได้ (แอดมินแก้ไขได้)
 */
function eventAuth_(p, needAdmin, opt) {
  const user = auth_(p.token);
  const ev = findEvent_(p.e);
  if (!canAccess_(user, ev.d)) throw new AppError('FORBIDDEN_EVENT', 'บัญชีนี้ไม่มีสิทธิ์ใช้งานเขตนี้');
  if (needAdmin && user.role !== 'admin') throw new AppError('FORBIDDEN', 'ต้องเป็นผู้ดูแลระบบ');
  if (opt && opt.write && ev.status === EV_CLOSED && user.role !== 'admin') {
    throw new AppError('EVENT_CLOSED', 'รอบงานนี้ปิดแล้ว ติดต่อผู้ดูแลระบบหากต้องการแก้ไข');
  }
  return { user, ev };
}

/** รายการเขต (เฉพาะที่เข้าถึงได้) และรอบงานของเขตเหล่านั้น สำหรับหน้าเลือกเขต/วันที่ */
function myEvents_(p) {
  const user = auth_(p.token);
  const districts = readDistricts_().filter((d) => canAccess_(user, d.id));
  const ids = {};
  districts.forEach((d) => { ids[d.id] = true; });
  const events = readEvents_().filter((e) => ids[e.d])
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map(evOut_);
  return { districts, events, today: today_() };
}

/** ทุกรอบงานของทุกเขต พร้อมจำนวนบริษัท/คน (แอดมินส่วนกลางเท่านั้น) สำหรับเข้าไปดู/ย้ายเขต */
function allEvents_(p) {
  auth_(p.token, 'central');
  const sums = {};
  const add = (eid, comp, ppl) => { const s = sums[eid] || (sums[eid] = { companies: 0, people: 0 }); s.companies += comp; s.people += ppl; };
  const ck = sheet_(SHEET.CHECKINS);
  if (ck.getLastRow() >= 2) {
    ck.getRange(2, 1, ck.getLastRow() - 1, CHECKIN_HEADERS.length).getValues().forEach((r) => {
      const eid = String(r[K.EID]).trim();
      if (eid) add(eid, 1, Number(r[K.COUNT]) || 0);
    });
  }
  const reg = ss_().getSheetByName(SHEET.REG);
  if (reg && reg.getLastRow() >= 2) {
    reg.getRange(2, 1, reg.getLastRow() - 1, REG_HEADERS.length).getValues().forEach((r) => {
      const eid = String(r[R.EID]).trim();
      if (eid) add(eid, 0, 1);
    });
  }
  const events = readEvents_().slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .map((e) => Object.assign(evOut_(e), sums[e.id] || { companies: 0, people: 0 }));
  return { districts: readDistricts_(), events, today: today_() };
}

/**
 * ลบรอบงาน (แอดมินของเขตนั้น/แอดมินกลาง) เช่นรอบที่สร้างไว้ทดสอบ
 * - รอบว่าง: ลบได้ทันที · รอบที่มีข้อมูล: ต้องส่ง confirm = DELETE และระบบสำรองข้อมูลของรอบเป็นแท็บใหม่ใน Sheet ก่อนลบ
 * - ประวัติในแท็บ Log ไม่ถูกลบ
 */
function deleteEvent_(p) {
  const { user, ev } = eventAuth_(p, true);
  const eid = ev.id;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  const ts = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss');
  const backups = [];
  let people = 0, companies = 0;
  const phoneKeys = [];
  try {
    const reg = ss_().getSheetByName(SHEET.REG);
    const ck = sheet_(SHEET.CHECKINS);
    const rows = (sh, w) => (sh && sh.getLastRow() >= 2 ? sh.getRange(2, 1, sh.getLastRow() - 1, w).getValues() : []);
    const regVals = rows(reg, REG_HEADERS.length);
    const ckVals = rows(ck, CHECKIN_HEADERS.length);
    const regMine = regVals.filter((r) => String(r[R.EID]).trim() === eid);
    const ckMine = ckVals.filter((r) => String(r[K.EID]).trim() === eid);
    if ((regMine.length || ckMine.length) && String(p.confirm || '') !== 'DELETE') {
      throw new AppError('NOT_EMPTY', 'รอบนี้มีข้อมูลการลงทะเบียน ต้องพิมพ์ DELETE เพื่อยืนยันการลบ');
    }
    if (regMine.length) backups.push(backupRows_(`สำรอง_ผู้เข้างาน_${eid}_${ts}`, REG_HEADERS, regMine, [0]));
    if (ckMine.length) backups.push(backupRows_(`สำรอง_บริษัท_${eid}_${ts}`, CHECKIN_HEADERS, ckMine, [4]));
    if (regMine.length) {
      const keep = regVals.filter((r) => String(r[R.EID]).trim() !== eid);
      regMine.forEach((r) => { phoneKeys.push(phoneKey_(eid, r[R.PHONE])); });
      people = regMine.length;
      reg.getRange(2, 1, regVals.length, REG_HEADERS.length).clearContent();
      if (keep.length) {
        keep.forEach((r) => { r[R.PHONE] = normPhone_(r[R.PHONE]); });
        const range = reg.getRange(2, 1, keep.length, REG_HEADERS.length);
        range.setNumberFormats(keep.map(() => REG_FORMATS));
        range.setValues(keep);
      }
    }
    if (ckMine.length) {
      const keep = ckVals.filter((r) => String(r[K.EID]).trim() !== eid);
      companies = ckMine.length;
      ck.getRange(2, 1, ckVals.length, CHECKIN_HEADERS.length).clearContent();
      if (keep.length) {
        const range = ck.getRange(2, 1, keep.length, CHECKIN_HEADERS.length);
        range.setNumberFormats(keep.map(() => ['@', '@', '@', '0', 'dd/MM/yyyy HH:mm:ss', '@']));
        range.setValues(keep);
      }
    }
    const evSh = sheet_(SHEET.EVENTS);
    const i = readEventsRaw_(evSh).findIndex((x) => x.id === eid);
    if (i >= 0) evSh.deleteRow(i + 2);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const cache = CacheService.getScriptCache();
  for (let i = 0; i < phoneKeys.length; i += 100) cache.removeAll(phoneKeys.slice(i, i + 100));
  invalidateEvents_();
  dropListCache_(eid);
  if (people) syncOfflistSheet_();
  log_('EVENT_DELETE', { id: eid, name: `ลบรอบ ${districtName_(ev.d)} ${ev.date} (ผู้เข้างาน ${people} คน, บริษัท ${companies})` }, people, user, eid);
  return { deleted: eid, people, companies, backups };
}

/**
 * ย้ายรายชื่อไปรอบวันอื่น "ในเขตเดียวกัน" (แอดมินของเขตนั้น) — กรณีลงทะเบียนข้ามวัน
 * - ส่ง id (PEA No. / รหัสนอกรายชื่อ) อย่างเดียว = ย้ายทั้งบริษัท: เช็คอินของเจ้าหน้าที่ + ผู้ลงทะเบียนรายคนทุกคนของบริษัทนั้น
 * - ส่ง phone ด้วย = ย้ายเฉพาะผู้ลงทะเบียนคนนั้น
 * - date = วันที่ปลายทาง (รอบยังไม่มีจะถูกสร้างให้) เวลาที่บันทึกไว้เดิมไม่เปลี่ยน
 */
function moveEntry_(p) {
  const { user, ev } = eventAuth_(p, true, { write: true });
  const date = String(p.date || '').trim();
  if (!validDate_(date)) throw new AppError('BAD_INPUT', 'วันที่ไม่ถูกต้อง');
  const nid = eventId_(ev.d, date);
  if (nid === ev.id) throw new AppError('BAD_INPUT', 'เลือกวันที่ที่ต่างจากรอบปัจจุบัน');
  const id = String(p.id || '').trim();
  if (!id) throw new AppError('BAD_INPUT', 'ไม่ได้ระบุบริษัท');
  const phone = p.phone ? normPhone_(p.phone) : '';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  let movedCheckin = false, movedPeople = 0, created = false, target;
  try {
    const evSh = sheet_(SHEET.EVENTS);
    target = readEventsRaw_(evSh).find((e) => e.id === nid);
    // ตรวจทุกอย่างก่อนเขียน เพื่อไม่ให้ย้ายค้างครึ่งทาง
    const ck = sheet_(SHEET.CHECKINS);
    const ckVals = ck.getLastRow() >= 2 ? ck.getRange(2, 1, ck.getLastRow() - 1, CHECKIN_HEADERS.length).getValues() : [];
    let ckRow = -1;
    if (!phone) {
      ckRow = ckVals.findIndex((r) => String(r[K.EID]).trim() === ev.id && String(r[K.ID]).trim() === id);
      if (ckRow >= 0 && ckVals.some((r) => String(r[K.EID]).trim() === nid && String(r[K.ID]).trim() === id)) {
        throw new AppError('ALREADY', 'บริษัทนี้เช็คอินในวันที่ปลายทางแล้ว');
      }
    }
    const reg = regSheet_();
    const regVals = reg.getLastRow() >= 2 ? reg.getRange(2, 1, reg.getLastRow() - 1, REG_HEADERS.length).getValues() : [];
    const regRows = [];
    regVals.forEach((r, i) => {
      if (String(r[R.EID]).trim() !== ev.id || String(r[R.ID]).trim() !== id) return;
      if (phone && normPhone_(r[R.PHONE]) !== phone) return;
      regRows.push(i);
    });
    const targetPhones = {};
    regVals.forEach((r) => { if (String(r[R.EID]).trim() === nid) targetPhones[normPhone_(r[R.PHONE])] = true; });
    regRows.forEach((i) => {
      if (targetPhones[normPhone_(regVals[i][R.PHONE])]) {
        throw new AppError('DUPLICATE', `เบอร์ ${normPhone_(regVals[i][R.PHONE])} ลงทะเบียนในวันที่ปลายทางแล้ว`);
      }
    });
    if (ckRow < 0 && !regRows.length) throw new AppError('NOT_FOUND', 'ไม่พบรายการที่จะย้าย (อาจถูกย้ายหรือลบไปแล้ว)');

    if (!target) {
      appendEventRow_(evSh, [nid, ev.d, date, newEventCode_(), EV_OPEN, user.username, new Date()]);
      target = { id: nid, d: ev.d, date, status: EV_OPEN };
      created = true;
    }
    if (ckRow >= 0) { ck.getRange(ckRow + 2, K.EID + 1).setValue(nid); movedCheckin = true; }
    regRows.forEach((i) => { reg.getRange(i + 2, R.EID + 1).setValue(nid); });
    movedPeople = regRows.length;
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const cache = CacheService.getScriptCache();
  if (phone) cache.remove(phoneKey_(ev.id, phone));
  dropListCache_(ev.id);
  dropListCache_(nid);
  invalidateEvents_();
  if (id.indexOf(OFFLIST_PREFIX) === 0) syncOfflistSheet_();
  const name = companyName_(id) || id;
  log_('MOVE_ENTRY', { id, name: `${name}: ${ev.date} → ${date}${phone ? ' (เฉพาะ ' + phone + ')' : ''}` }, movedPeople, user, ev.id);
  return { movedCheckin, movedPeople, created, event: evOut_(target) };
}

/** แก้ EventID ของแถวในคอลัมน์ที่ระบุ (เช่นย้ายรอบไปเขตอื่น) */
function renameEid_(sh, eidCol, from, to) {
  if (!sh) return 0;
  const last = sh.getLastRow();
  if (last < 2) return 0;
  const rng = sh.getRange(2, eidCol + 1, last - 1, 1);
  let n = 0;
  rng.setValues(rng.getValues().map((r) => { if (String(r[0]).trim() === from) { n++; return [to]; } return [r[0]]; }));
  return n;
}

/** ย้ายรอบงานไปเขตอื่น (แอดมินส่วนกลาง): ใช้กับข้อมูลเดิมที่ยังไม่ทราบเขต — EventID เปลี่ยนตามเขตใหม่ */
function moveEvent_(p) {
  const user = auth_(p.token, 'central');
  const ev = findEvent_(p.e);
  const nd = String(p.d || '').trim().toUpperCase();
  if (!findDistrictRow_(nd)) throw new AppError('BAD_INPUT', 'ไม่พบเขตนี้');
  if (nd === ev.d) return { event: evOut_(ev) };
  const nid = eventId_(nd, ev.date);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  try {
    const evSh = sheet_(SHEET.EVENTS);
    const raw = readEventsRaw_(evSh);
    if (raw.some((e) => e.id === nid)) throw new AppError('DUPLICATE', 'เขตปลายทางมีรอบงานวันที่นี้อยู่แล้ว');
    const i = raw.findIndex((e) => e.id === ev.id);
    if (i < 0) throw new AppError('NO_EVENT', 'ไม่พบรอบงานนี้');
    evSh.getRange(i + 2, E.ID + 1, 1, 2).setNumberFormat('@').setValues([[nid, nd]]);
    renameEid_(sheet_(SHEET.CHECKINS), K.EID, ev.id, nid);
    renameEid_(sheet_(SHEET.REG), R.EID, ev.id, nid);
    renameEid_(sheet_(SHEET.LOG), 6, ev.id, nid);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  invalidateEvents_();
  dropListCache_(ev.id);
  log_('EVENT_MOVE', { id: nid, name: `ย้ายรอบ ${ev.date} จาก ${districtName_(ev.d)} ไป ${districtName_(nd)}` }, 0, user, nid);
  return { event: evOut_({ id: nid, d: nd, date: ev.date, status: ev.status }) };
}

/** เปิดรอบงานของเขต+วันที่ (มีอยู่แล้วคืนรอบเดิม) — เจ้าหน้าที่เปิดได้เฉพาะวันนี้ แอดมินเปิดวันไหนก็ได้ */
function createEvent_(p) {
  const user = auth_(p.token);
  const d = String(p.d || '').trim().toUpperCase();
  if (!findDistrictRow_(d)) throw new AppError('BAD_INPUT', 'ไม่พบเขตนี้');
  if (!canAccess_(user, d)) throw new AppError('FORBIDDEN_EVENT', 'บัญชีนี้ไม่มีสิทธิ์ใช้งานเขตนี้');
  const date = String(p.date || '').trim();
  if (!validDate_(date)) throw new AppError('BAD_INPUT', 'วันที่ไม่ถูกต้อง');
  if (user.role !== 'admin' && date !== today_()) {
    throw new AppError('FORBIDDEN', 'เจ้าหน้าที่เปิดรอบงานได้เฉพาะวันนี้ หากต้องการวันอื่นให้ผู้ดูแลระบบเปิดให้');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new AppError('BUSY', 'ระบบมีผู้ใช้งานพร้อมกันจำนวนมาก กรุณาลองอีกครั้ง');
  try {
    const sh = sheet_(SHEET.EVENTS);
    const eid = eventId_(d, date);
    const found = readEventsRaw_(sh).find((e) => e.id === eid);
    if (found) return { event: evOut_(found), created: false };
    appendEventRow_(sh, [eid, d, date, newEventCode_(), EV_OPEN, user.username, new Date()]);
    SpreadsheetApp.flush();
    invalidateEvents_();
    log_('EVENT_CREATE', { id: eid, name: `เปิดรอบงาน ${districtName_(d)} วันที่ ${date}` }, 0, user, eid);
    return { event: evOut_({ id: eid, d, date, status: EV_OPEN }), created: true };
  } finally {
    lock.releaseLock();
  }
}

/** แก้คอลัมน์หนึ่งของแถวรอบงาน (อ่านจากชีตจริง ไม่ใช่ cache) */
function setEventCell_(eid, col, value) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  try {
    const sh = sheet_(SHEET.EVENTS);
    const i = readEventsRaw_(sh).findIndex((e) => e.id === eid);
    if (i < 0) throw new AppError('NO_EVENT', 'ไม่พบรอบงานนี้');
    sh.getRange(i + 2, col + 1).setNumberFormat('@').setValue(value);
    SpreadsheetApp.flush();
    invalidateEvents_();
  } finally {
    lock.releaseLock();
  }
}

/** เปิด/ปิดรอบงาน (ปิดแล้วเจ้าหน้าที่และผู้เข้างานลงทะเบียนเพิ่มไม่ได้ แอดมินยังแก้ไขได้) */
function setEventStatus_(p) {
  const { user, ev } = eventAuth_(p, true);
  if (p.status !== EV_OPEN && p.status !== EV_CLOSED) throw new AppError('BAD_INPUT', 'สถานะรอบงานไม่ถูกต้อง');
  const status = p.status;
  setEventCell_(ev.id, E.STATUS, status);
  log_(status === EV_CLOSED ? 'EVENT_CLOSE' : 'EVENT_OPEN', { id: ev.id, name: `${districtName_(ev.d)} ${ev.date}` }, 0, user, ev.id);
  return { event: evOut_(Object.assign({}, ev, { status })) };
}

function setEventCode_(p) {
  const { user, ev } = eventAuth_(p, true);
  const code = String(p.code || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{4,20}$/.test(code)) throw new AppError('BAD_INPUT', 'รหัสงานใช้ A-Z และ 0-9 ความยาว 4–20 ตัว');
  setEventCell_(ev.id, E.CODE, code);
  log_('EVENT_CODE', { id: ev.id, name: `${districtName_(ev.d)} ${ev.date}` }, 0, user, ev.id);
  return { code };
}

/** หน้าลงทะเบียนของผู้เข้างาน (สแกน QR): ตรวจ EventID + รหัสงาน แล้วส่งรายชื่อบริษัท (ไม่มีสถิติ/ข้อมูลของรอบ) */
function regInit_(p) {
  const ev = findEvent_(p.e);
  const code = String(p.code || '').trim().toUpperCase();
  if (!code || code !== ev.code) {
    throw new AppError('BAD_CODE', 'รหัสงานไม่ถูกต้อง กรุณาสแกน QR Code ที่จุดลงทะเบียนหน้างาน');
  }
  const event = { dn: districtName_(ev.d), date: ev.date, status: ev.status, today: today_() };
  return { __raw: '{"event":' + JSON.stringify(event) + ',"companies":' + masterJson_() + '}' };
}

/* ------------------------------------------------------------------ */
/* Companies (รายชื่อหลัก ใช้ร่วมกันทุกเขต) + Checkins ของแต่ละรอบ        */
/* ------------------------------------------------------------------ */

/** รายชื่อหลัก: [[PEA No., ชื่อบริษัท, เลขที่ มท.], ...] เฉพาะแถวที่มีทั้ง PEA No. และชื่อบริษัท */
function readMaster_() {
  const sh = sheet_(SHEET.COMPANIES);
  const last = sh.getLastRow();
  const out = [];
  if (last < 2) return out;
  sh.getRange(2, 1, last - 1, 3).getValues().forEach((r) => {
    const id = String(r[C.ID]).trim();
    const name = String(r[C.NAME]).trim();
    if (id && name) out.push([id, name, String(r[C.MT]).trim()]);
  });
  return out;
}

const LIST_TTL_SEC = 8; // การลงทะเบียนเองไม่ล้าง cache ทุกครั้ง จึงเห็นผลภายใน ~8 วินาที
const CHUNK = 90000;

/** รายชื่อหลักแบบย่อ [[id, name], ...] ใช้กับหน้าลงทะเบียนสาธารณะ (cache 2 นาที แบ่งเป็นชิ้น) */
/** รายชื่อบริษัทแก้ใน Sheet นาน ๆ ครั้ง: cache ไว้นาน ลดการอ่าน Sheet 20,000 แถวซ้ำ (แก้แล้วอยากให้เห็นทันที → รัน refreshCompanyCache ใน editor) */
const MASTER_TTL_SEC = 900;

/** [[PEA No., ชื่อ, เลขที่ มท.], ...] จาก cache (3 คอลัมน์ ใช้สร้างรายการของเจ้าหน้าที่) */
function masterRows_() {
  const cache = CacheService.getScriptCache();
  const head = cache.get('mm_head');
  if (head) {
    const { v, n } = JSON.parse(head);
    const keys = Array.from({ length: n }, (_, i) => 'mm_' + v + '_' + i);
    const got = cache.getAll(keys);
    if (!keys.some((k) => got[k] == null)) return JSON.parse(keys.map((k) => got[k]).join(''));
  }
  const rows = readMaster_();
  const json = JSON.stringify(rows);
  const v = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8)).slice(0, 10);
  const n = Math.ceil(json.length / CHUNK) || 1;
  const parts = {};
  for (let i = 0; i < n; i++) parts['mm_' + v + '_' + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
  cache.putAll(parts, MASTER_TTL_SEC + 30);
  cache.put('mm_head', JSON.stringify({ v, n }), MASTER_TTL_SEC);
  return rows;
}

/** รันใน Apps Script editor หลังแก้รายชื่อบริษัทในแท็บ Companies เพื่อให้เห็นผลทันที (ไม่รันก็เห็นเองภายใน ~15 นาที) */
function refreshCompanyCache() {
  const cache = CacheService.getScriptCache();
  cache.removeAll(['mst_head', 'mm_head', 'cidx_ok']);
  bumpListGen_();
  Logger.log('ล้าง cache รายชื่อบริษัทแล้ว');
}

function masterJson_() {
  const cache = CacheService.getScriptCache();
  const head = cache.get('mst_head');
  if (head) {
    const { v, n } = JSON.parse(head);
    const keys = Array.from({ length: n }, (_, i) => 'mst_' + v + '_' + i);
    const got = cache.getAll(keys);
    if (!keys.some((k) => got[k] == null)) return keys.map((k) => got[k]).join('');
  }
  const json = JSON.stringify(readMaster_().map((m) => [m[0], m[1]]));
  const v = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8)).slice(0, 10);
  const n = Math.ceil(json.length / CHUNK) || 1;
  const parts = {};
  for (let i = 0; i < n; i++) parts['mst_' + v + '_' + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
  cache.putAll(parts, MASTER_TTL_SEC + 30);
  cache.put('mst_head', JSON.stringify({ v, n }), MASTER_TTL_SEC);
  return json;
}

/** เช็คอินของรอบงาน: { sh, byId: { PEA No. → { row, count, time, by } } } */
function readCheckins_(eid) {
  const sh = sheet_(SHEET.CHECKINS);
  const last = sh.getLastRow();
  const byId = {};
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, CHECKIN_HEADERS.length).getValues().forEach((r, i) => {
      if (String(r[K.EID]).trim() !== eid) return;
      const id = String(r[K.ID]).trim();
      if (!id) return;
      byId[id] = {
        row: i + 2,
        count: Number(r[K.COUNT]) || 0,
        time: r[K.TIME] instanceof Date ? r[K.TIME].getTime() : 0,
        by: String(r[K.BY]).trim(),
      };
    });
  }
  return { sh, byId };
}

function appendCheckin_(sh, row) {
  const r = sh.getLastRow() + 1;
  const need = r - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), Math.max(need, 200));
  const range = sh.getRange(r, 1, 1, CHECKIN_HEADERS.length);
  range.setNumberFormats([['@', '@', '@', '0', 'dd/MM/yyyy HH:mm:ss', '@']]);
  range.setValues([row]);
}

/* ---------- Cache รายชื่อของแต่ละรอบ (ลดการอ่าน Sheet) ----------
 * เก็บ JSON แบบย่อใน CacheService แบ่งเป็นชิ้น (ค่าละไม่เกิน 100KB) แยกตาม EventID
 * - เช็คอิน/ยกเลิก/แก้จำนวน: เขียนทับ cache ทันที (write-through)
 * - ลงทะเบียนเอง / แก้ไขใน Sheet โดยตรง: เห็นผลภายใน LIST_TTL_SEC วินาที
 */

/**
 * แปลงเป็นรูปแบบย่อ:
 * c = [[id, name, mt, arrived(0/1), count, timeMs, by, staff(0/1), self], ...]
 * - staff = เจ้าหน้าที่เช็คอินให้ (แท็บ Checkins), self = จำนวนคนที่ลงทะเบียนเอง (แท็บ Registrations)
 * - ไม่มีข้อมูลส่วนบุคคลของผู้ลงทะเบียนในผลลัพธ์
 */
function buildList_(master, byId, agg) {
  const rows = [];
  let arrived = 0, people = 0;
  master.forEach((m) => {
    const k = byId[m[0]];
    const reg = agg.by[m[0]] || { n: 0, first: 0 };
    const staff = !!k;
    const isArrived = staff || reg.n > 0;
    const count = (staff ? k.count : 0) + reg.n;
    const times = [staff ? k.time : 0, reg.first].filter(Boolean);
    const by = staff ? (reg.n ? `${k.by} + ${PERSON_LABEL} ${reg.n}` : k.by) : (reg.n ? PERSON_LABEL : '');
    if (isArrived) { arrived++; people += count; }
    rows.push([m[0], m[1], m[2], isArrived ? 1 : 0, count, times.length ? Math.min.apply(null, times) : 0, by, staff ? 1 : 0, reg.n]);
  });
  // บริษัทนอกรายชื่อ: x = [[id, name, count, firstMs], ...] (ไม่นับรวมกับรายชื่อหลัก)
  const off = Object.keys(agg.off || {}).map((id) => [id, agg.off[id].name, agg.off[id].n, agg.off[id].first]);
  const offPeople = off.reduce((n, x) => n + x[2], 0);
  const json = JSON.stringify({
    c: rows,
    x: off,
    s: {
      total: rows.length, arrived, remaining: rows.length - arrived, people, self: agg.total,
      offCompanies: off.length, offPeople, allPeople: people + offPeople,
    },
  });
  const v = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, json, Utilities.Charset.UTF_8)).slice(0, 12);
  return { v, json };
}

function cacheList_(eid, list) {
  const cache = CacheService.getScriptCache();
  const parts = {};
  const n = Math.ceil(list.json.length / CHUNK) || 1;
  for (let i = 0; i < n; i++) parts['list_' + eid + '_' + list.v + '_' + i] = list.json.slice(i * CHUNK, (i + 1) * CHUNK);
  cache.putAll(parts, LIST_TTL_SEC + 30);
  cache.put('list_head_' + eid, JSON.stringify({ v: list.v, n }), LIST_TTL_SEC);
}

function cachedList_(eid) {
  const cache = CacheService.getScriptCache();
  const head = cache.get('list_head_' + eid);
  if (!head) return null;
  const { v, n } = JSON.parse(head);
  return { v, n, getJson: () => {
    const keys = Array.from({ length: n }, (_, i) => 'list_' + eid + '_' + v + '_' + i);
    const got = cache.getAll(keys);
    if (keys.some((k) => got[k] == null)) return null;
    return keys.map((k) => got[k]).join('');
  } };
}

/** ให้การอ่านครั้งถัดไปสร้างรายชื่อของรอบนี้ใหม่จาก Sheet */
function dropListCache_(eid) {
  bumpListGen_();
  CacheService.getScriptCache().removeAll(['list_head_' + eid, 'reg_phones_' + eid]);
}

/** ถ้าลูกค้าส่ง v ที่ตรงกับข้อมูลล่าสุดมา ตอบสั้น ๆ ว่าไม่มีการเปลี่ยนแปลง */
function listCompanies_(p) {
  const { ev } = eventAuth_(p, false);
  const eid = ev.id;
  const clientV = p.v;
  const hit = cachedList_(eid);
  if (hit) {
    if (clientV && clientV === hit.v) return { v: hit.v, same: true };
    const json = hit.getJson();
    if (json) return { v: hit.v, d: JSON.parse(json) };
  }
  const cache = CacheService.getScriptCache();
  const gen = cache.get('list_gen');
  const list = buildList_(masterRows_(), readCheckins_(eid).byId, regAgg_(eid));
  // ถ้าระหว่างอ่านมีการเขียนข้อมูล (gen เปลี่ยน) ข้อมูลชุดนี้อาจเก่ากว่า cache ที่เพิ่งเขียน จึงไม่เขียนทับ
  if (cache.get('list_gen') === gen) cacheList_(eid, list);
  if (clientV && clientV === list.v) return { v: list.v, same: true };
  return { v: list.v, d: JSON.parse(list.json) };
}

/** เปลี่ยน "รุ่น" ของ list cache ทุกครั้งที่มีการเขียน เพื่อให้การ rebuild ที่อ่านข้อมูลก่อนหน้านั้นไม่เขียน cache ทับ */
function bumpListGen_() {
  CacheService.getScriptCache().put('list_gen', Utilities.getUuid(), 3600);
}

/**
 * อ่าน-แก้-เขียนแถวเช็คอินของบริษัทหนึ่งในรอบงาน ภายใต้ lock แล้วอัปเดต cache จากข้อมูลในหน่วยความจำ
 * fn(current) คืน { op: 'add' | 'set' | 'delete', count, by, after } — after รันหลังเขียนสำเร็จ (เช่น บันทึก Log)
 */
function mutateCheckin_(ev, id, fn) {
  const target = String(id || '').trim();
  if (!target) throw new AppError('BAD_INPUT', 'ไม่ได้ระบุบริษัท');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new AppError('BUSY', 'ระบบมีผู้ใช้งานพร้อมกันจำนวนมาก กรุณาลองอีกครั้ง');
  try {
    const master = masterRows_();
    const m = master.find((x) => x[0] === target);
    if (!m) throw new AppError('NOT_FOUND', 'ไม่พบบริษัทนี้ในรายชื่อ (อาจถูกลบหรือแก้ไขใน Sheet)');
    const ck = readCheckins_(ev.id);
    const k = ck.byId[target];
    const current = { id: m[0], name: m[1], mt: m[2], arrived: !!k, count: k ? k.count : 0, time: k ? k.time : 0, by: k ? k.by : '' };
    const res = fn(current);
    if (res.op === 'add') {
      const now = new Date();
      appendCheckin_(ck.sh, [ev.id, m[0], m[1], res.count, now, res.by]);
      ck.byId[target] = { row: -1, count: res.count, time: now.getTime(), by: res.by };
    } else if (res.op === 'set') {
      ck.sh.getRange(k.row, K.COUNT + 1).setValue(res.count);
      k.count = res.count;
    } else if (res.op === 'delete') {
      ck.sh.deleteRow(k.row);
      delete ck.byId[target];
    }
    SpreadsheetApp.flush();
    if (res.after) res.after();
    const list = buildList_(master, ck.byId, regAgg_(ev.id));
    bumpListGen_();
    cacheList_(ev.id, list);
    return { v: list.v, d: JSON.parse(list.json) };
  } finally {
    lock.releaseLock();
  }
}

function validCount_(v) {
  const count = (v === null || v === undefined || String(v).trim() === '') ? NaN : Number(v);
  if (!(Number.isInteger(count) && count >= 1 && count <= 999)) throw new AppError('BAD_INPUT', 'จำนวนคนต้องอยู่ระหว่าง 1–999');
  return count;
}

function checkin_(p) {
  const { user, ev } = eventAuth_(p, false, { write: true });
  const count = validCount_(p.count);
  return mutateCheckin_(ev, p.id, (current) => {
    if (current.arrived) {
      throw new AppError('ALREADY', `"${current.name}" ลงทะเบียนไปแล้ว${current.by ? ' โดย ' + current.by : ''}`);
    }
    return { op: 'add', count, by: user.name, after: () => log_('CHECKIN', current, count, user, ev.id) };
  });
}

/** ยกเลิกการเช็คอิน (เฉพาะผู้ดูแลระบบ) */
function undo_(p) {
  const { user, ev } = eventAuth_(p, true, { write: true });
  return mutateCheckin_(ev, p.id, (current) => {
    if (!current.arrived) throw new AppError('NOT_ARRIVED', `"${current.name}" ยังไม่ได้ลงทะเบียน`);
    return { op: 'delete', after: () => log_('UNDO', current, current.count, user, ev.id) };
  });
}

/** แก้จำนวนคนที่เจ้าหน้าที่เช็คอินไว้ (เฉพาะผู้ดูแลระบบ) — บันทึกค่าเดิม→ค่าใหม่ใน Log */
function setCount_(p) {
  const { user, ev } = eventAuth_(p, true, { write: true });
  const count = validCount_(p.count);
  return mutateCheckin_(ev, p.id, (current) => {
    if (!current.arrived) throw new AppError('NOT_ARRIVED', `"${current.name}" ยังไม่ได้เช็คอินโดยเจ้าหน้าที่ จึงแก้จำนวนไม่ได้`);
    const before = current.count;
    return {
      op: 'set', count,
      after: () => log_('EDIT_COUNT', { id: current.id, name: `${current.name} (${before} → ${count})` }, count, user, ev.id),
    };
  });
}

/** กัน formula injection: ข้อความที่ขึ้นต้นด้วย = + - @ จะถูกเขียนเป็นข้อความ ไม่ใช่สูตร */
function safeCell_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function log_(action, company, count, user, eid) {
  sheet_(SHEET.LOG).appendRow([new Date(), action, safeCell_(company.id), safeCell_(company.name), count, safeCell_(user.name + ' (' + user.username + ')'), safeCell_(eid || '')]);
}

/* ------------------------------------------------------------------ */
/* Users & sessions                                                   */
/* ------------------------------------------------------------------ */

function readUsers_() {
  const sh = ss_().getSheetByName(SHEET.USERS);
  const last = sh.getLastRow();
  const values = last < 2 ? [] : sh.getRange(2, 1, last - 1, USER_HEADERS.length).getValues();
  return { sh, values };
}

/* ------------------------------------------------------------------ */
/* ผู้เข้างานลงทะเบียนเอง (ผูกกับรอบงานด้วยคอลัมน์ EventID)               */
/* ------------------------------------------------------------------ */

const PHONE_TTL_SEC = 6 * 60 * 60;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** กุญแจ cache กันเบอร์ซ้ำ: แยกตามรอบงาน (เบอร์เดิมลงทะเบียนในรอบใหม่ได้ ซ้ำได้เฉพาะในรอบเดียวกัน) */
function phoneKey_(eid, phone) {
  return 'ph_' + eid + '_' + normPhone_(phone);
}

/** แท็บ Registrations (สร้างให้อัตโนมัติถ้ายังไม่มี) */
function regSheet_() {
  const ss = ss_();
  let sh = ss.getSheetByName(SHEET.REG);
  if (sh) return sh;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) throw new AppError('BUSY', 'ระบบมีผู้ใช้งานพร้อมกันจำนวนมาก กรุณาลองอีกครั้ง');
  try {
    sh = ss.getSheetByName(SHEET.REG) || ensureSheet_(ss, SHEET.REG, REG_HEADERS);
    sh.getRange('A:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
    sh.getRange('G:G').setNumberFormat('@');
    sh.getRange('I:I').setNumberFormat('@');
    return sh;
  } finally {
    lock.releaseLock();
  }
}

const REG_FORMATS = ['dd/MM/yyyy HH:mm:ss', '@', '@', '@', '@', '@', '@', '@', '@'];

/** เขียนแถวต่อท้าย Registrations โดยตั้งรูปแบบเป็นข้อความก่อน (เบอร์โทรไม่ถูกตัด 0 และไม่ต้องใส่ ' นำหน้า) — เรียกภายใน lock เท่านั้น */
function appendRegRows_(sh, rows) {
  const r = sh.getLastRow() + 1;
  const need = r + rows.length - 1 - sh.getMaxRows();
  if (need > 0) sh.insertRowsAfter(sh.getMaxRows(), Math.max(need, 200));
  ensureRegFormats_(sh);
  sh.getRange(r, 1, rows.length, REG_HEADERS.length).setValues(rows);
}

/**
 * ตั้งรูปแบบ "ข้อความ" ให้ทุกแถวของ Registrations ไว้ล่วงหน้าครั้งเดียว (แล้วจำจำนวนแถวที่ตั้งแล้วไว้)
 * แทนการตั้งทุกครั้งที่บันทึกคน 1 คน ซึ่งช้าและอยู่ในช่วงถือ lock — เบอร์ไม่ถูกตัด 0 และข้อความที่ขึ้นต้นด้วย = ไม่ถูกตีเป็นสูตร
 */
function ensureRegFormats_(sh) {
  const props = PropertiesService.getScriptProperties();
  const done = Number(props.getProperty('REG_FMT_ROWS') || 0);
  const max = sh.getMaxRows();
  if (done === max) return;
  if (max > done) {
    const from = Math.max(done, 1) + 1;
    const n = max - from + 1;
    sh.getRange(from, 1, n, REG_HEADERS.length).setNumberFormats(Array.from({ length: n }, () => REG_FORMATS));
  }
  props.setProperty('REG_FMT_ROWS', String(max));
}

const CIDX_BUCKETS = 128;
function cidxBucket_(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % CIDX_BUCKETS;
}

/**
 * ชื่อบริษัทจาก PEA No. (ว่าง = ไม่มี) — เดิมเก็บดัชนีทั้งหมดเป็น cache ก้อนเดียวซึ่งเกิน 100 KB เมื่อมี 20,000 บริษัท จึงไม่เคยติด cache
 * และทุกการลงทะเบียนต้องอ่าน Sheet ใหม่ ตอนนี้แบ่งเป็น bucket เล็ก ๆ อ่านจาก cache แค่ก้อนเดียว
 */
function companyName_(id) {
  id = String(id || '').trim();
  if (!id) return '';
  const cache = CacheService.getScriptCache();
  if (cache.get('cidx_ok')) {
    const b = cache.get('cidx_' + cidxBucket_(id));
    if (b != null) return JSON.parse(b)[id] || '';
  }
  const buckets = [];
  for (let i = 0; i < CIDX_BUCKETS; i++) buckets.push({});
  masterRows_().forEach((m) => { const mid = String(m[0]).trim(); if (mid) buckets[cidxBucket_(mid)][mid] = String(m[1]).trim(); });
  const parts = {};
  buckets.forEach((o, i) => { parts['cidx_' + i] = JSON.stringify(o); });
  cache.putAll(parts, MASTER_TTL_SEC + 30);
  cache.put('cidx_ok', '1', MASTER_TTL_SEC);
  return buckets[cidxBucket_(id)][id] || '';
}

const OFFLIST_PREFIX = 'X-';

/** ทำชื่อบริษัทให้อยู่รูปเดียวกัน เพื่อจัดกลุ่ม เช่น "บริษัท เอบีซี จำกัด" = "บจก.เอบีซี" = "ABC Co., Ltd." กับ "abc" */
function normCompany_(name) {
  return String(name || '').toLowerCase()
    .replace(/\(มหาชน\)|มหาชน|บริษัท|บจก\.?|บมจ\.?|จำกัด|ห้างหุ้นส่วนสามัญ|ห้างหุ้นส่วน|หจก\.?|หสม\.?/g, '')
    .replace(/\b(company|co|ltd|limited|inc|corp|corporation|plc|public)\b\.?/g, '')
    .replace(/[\s.,()\-_&'"\/]/g, '');
}

/** รหัสบริษัทนอกรายชื่อ: X- + hash ของชื่อที่ทำให้อยู่รูปเดียวกันแล้ว (ชื่อเดียวกัน = รหัสเดียวกัน) */
function offlistId_(name) {
  const key = normCompany_(name) || String(name).trim().toLowerCase();
  return OFFLIST_PREFIX + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, key, Utilities.Charset.UTF_8)).replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
}

/** เหลือแต่ตัวเลข และเติม 0 นำหน้าที่ Sheet อาจตัดทิ้ง (เช่น 812345678 → 0812345678) */
function normPhone_(v) {
  let d = String(v == null ? '' : v).replace(/\D/g, '');
  if (d.startsWith('66') && d.length === 11) d = '0' + d.slice(2);
  if (d.length === 9 && d[0] !== '0') d = '0' + d;
  return d;
}

/** สรุปจำนวนคนที่ลงทะเบียนเองต่อบริษัท "ของรอบงานนี้" + เก็บรายการเบอร์ไว้กันซ้ำ */
function regAgg_(eid) {
  const sh = ss_().getSheetByName(SHEET.REG);
  const by = {};
  const off = {}; // บริษัทนอกรายชื่อ: id → { name, n, first }
  const phones = [];
  let total = 0;
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, REG_HEADERS.length).getValues().forEach((r) => {
      if (String(r[R.EID]).trim() !== eid) return;
      const id = String(r[R.ID]).trim();
      if (!id) return;
      const t = r[R.TIME] instanceof Date ? r[R.TIME].getTime() : 0;
      const a = by[id] || (by[id] = { n: 0, first: 0 });
      a.n++;
      total++;
      if (t && (!a.first || t < a.first)) a.first = t;
      if (id.indexOf(OFFLIST_PREFIX) === 0) {
        const o = off[id] || (off[id] = { name: String(r[R.COMPANY]).trim(), n: 0, first: 0 });
        o.n++;
        if (t && (!o.first || t < o.first)) { o.first = t; o.name = String(r[R.COMPANY]).trim() || o.name; }
      }
      const ph = normPhone_(r[R.PHONE]);
      if (ph) phones.push(ph);
    });
  }
  CacheService.getScriptCache().put('reg_phones_' + eid, JSON.stringify(phones), 60);
  return { by, off, phones, total };
}

/** ผู้เข้างานสแกน QR ลงทะเบียนเอง: ต้องมี EventID + รหัสงานของรอบนั้น และเป็นวันงาน */
function register_(p) {
  const ev = findEvent_(p.e);
  const code = String(p.code || '').trim().toUpperCase();
  if (!code || code !== ev.code) {
    throw new AppError('BAD_CODE', 'รหัสงานไม่ถูกต้อง กรุณาสแกน QR Code ที่จุดลงทะเบียนหน้างาน');
  }
  if (ev.status === EV_CLOSED) throw new AppError('EVENT_CLOSED', 'การลงทะเบียนของงานนี้ปิดแล้ว');
  const today = today_();
  if (ev.date !== today) {
    throw new AppError('EVENT_DATE', ev.date > today ? `ยังไม่ถึงวันงาน (วันงาน ${ev.date})` : `งานนี้สิ้นสุดแล้ว (วันงาน ${ev.date})`);
  }
  const channel = TEST_CHANNELS.indexOf(p.channel) >= 0 ? p.channel : SELF_LABEL;
  return addPerson_(p, { strict: true, channel, ev });
}

/** เจ้าหน้าที่ลงทะเบียนรายคนแทนผู้เข้างาน (บังคับแค่ชื่อและเบอร์) */
function staffRegister_(p) {
  const { user, ev } = eventAuth_(p, false, { write: true });
  const channel = TEST_CHANNELS.indexOf(p.channel) >= 0 ? p.channel : STAFF_CHANNEL_PREFIX + user.name;
  const r = addPerson_(p, { strict: false, channel, ev });
  bumpListGen_();
  CacheService.getScriptCache().remove('list_head_' + ev.id); // ให้หน้าเจ้าหน้าที่/แดชบอร์ดเห็นทันที
  if (!r.repeat) log_('ADD_PERSON', { id: r.id, name: r.company }, 1, user, ev.id);
  return r;
}

/**
 * บันทึกผู้เข้างาน 1 คนลงแท็บ Registrations (ของรอบงาน opt.ev)
 * strict = true (ผู้เข้างานกรอกเอง): บังคับ ชื่อ ตำแหน่ง อีเมล เบอร์
 * strict = false (เจ้าหน้าที่กรอกแทน): บังคับ ชื่อ เบอร์ ส่วนตำแหน่ง/อีเมล ไม่บังคับ
 * เบอร์ซ้ำตรวจเฉพาะในรอบงานเดียวกัน
 */
function addPerson_(p, opt) {
  const eid = opt.ev.id;
  const name = String(p.name || '').trim().replace(/\s+/g, ' ');
  const position = String(p.position || '').trim().replace(/\s+/g, ' ');
  const email = String(p.email || '').trim().toLowerCase();
  const phone = normPhone_(p.phone);
  if (name.length < 2 || name.length > 100) throw new AppError('BAD_INPUT', 'กรุณากรอกชื่อ-สกุล');
  if (position.length > 100 || (opt.strict && !position)) throw new AppError('BAD_INPUT', 'กรุณากรอกตำแหน่ง');
  if (email.length > 120 || ((opt.strict || email) && !EMAIL_RE.test(email))) throw new AppError('BAD_INPUT', 'รูปแบบอีเมลไม่ถูกต้อง');
  if (!/^0\d{8,9}$/.test(phone)) throw new AppError('BAD_INPUT', 'เบอร์โทรศัพท์ต้องเป็นตัวเลข 9–10 หลัก');

  // ตรวจบริษัทจากดัชนีชื่อบริษัท (อ่านแค่ 2 คอลัมน์ และ cache ไว้)
  let id = String(p.id || '').trim();
  let companyName;
  if (p.offlist || id.indexOf(OFFLIST_PREFIX) === 0) {
    // บริษัทนอกรายชื่อ: ผู้เข้างานพิมพ์ชื่อเอง ระบบจัดกลุ่มชื่อที่เขียนต่างกันให้เป็นบริษัทเดียวกัน
    companyName = String(p.companyName || '').trim().replace(/\s+/g, ' ');
    if (companyName.length < 2 || companyName.length > 150) throw new AppError('BAD_INPUT', 'กรุณากรอกชื่อบริษัท/หน่วยงาน');
    id = offlistId_(companyName);
  } else {
    companyName = companyName_(id);
    if (!companyName) throw new AppError('NOT_FOUND', 'ไม่พบบริษัทนี้ในรายชื่อ กรุณาติดต่อโต๊ะลงทะเบียน');
  }
  const row = [id, companyName];

  const cache = CacheService.getScriptCache();
  const pkey = phoneKey_(eid, phone);
  const dupMsg = (company) => `เบอร์นี้ลงทะเบียนแล้ว${company ? ` (${company})` : ''} หากต้องการแก้ไข กรุณาติดต่อโต๊ะลงทะเบียน`;
  // ส่งซ้ำข้อมูลเดิม (เช่น เน็ตหลุดหลังบันทึกไปแล้ว) ตอบสำเร็จพร้อมเวลาเดิม แทนการบอกว่าซ้ำ
  const checkDup = () => {
    const prev = JSON.parse(cache.get(pkey) || 'null');
    if (!prev) return null;
    if (prev.id === id && prev.name === name) return { time: prev.t, company: companyName, id, name, repeat: true };
    throw new AppError('DUPLICATE', dupMsg(prev.company));
  };
  // เช็คซ้ำรอบแรกนอก lock (ตอบเร็ว ไม่ต้องรอคิว)
  const again = checkDup();
  if (again) return again;
  const phones = JSON.parse(cache.get('reg_phones_' + eid) || 'null') || regAgg_(eid).phones;
  if (phones.indexOf(phone) >= 0) throw new AppError('DUPLICATE', dupMsg());

  const sh = regSheet_();
  // appendRow พร้อมกันหลาย request เขียนทับแถวเดียวกันได้ (ข้อมูลหาย — พบจาก load test)
  // จึงล็อกเฉพาะช่วงเขียนแถว ซึ่งสั้นมาก (ไม่อ่านทั้งชีตเหมือนการเช็คอินของเจ้าหน้าที่)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    throw new AppError('BUSY', 'ขณะนี้มีผู้ลงทะเบียนพร้อมกันจำนวนมาก กรุณากดลงทะเบียนอีกครั้ง');
  }
  let now;
  try {
    // เช็คซ้ำอีกครั้งภายใน lock กันกดส่งซ้ำพร้อมกัน
    const againInLock = checkDup();
    if (againInLock) return againInLock;
    now = new Date();
    appendRegRows_(sh, [[now, row[0], row[1], name, position, email, phone, opt.channel, eid]]);
    SpreadsheetApp.flush();
    cache.put(pkey, JSON.stringify({ company: row[1], id, name, t: now.getTime() }), PHONE_TTL_SEC);
  } finally {
    lock.releaseLock();
  }
  if (id.indexOf(OFFLIST_PREFIX) === 0) syncOfflistSheet_(); // สรุปบริษัทนอกรายชื่อลงแท็บแยก (เกิดไม่บ่อย จึงไม่กระทบความเร็ว)
  return { time: now.getTime(), company: row[1], id: row[0], name, position, email, phone, channel: opt.channel };
}

/** รายชื่อผู้เข้างานของบริษัท ในรอบงานนี้ (เฉพาะเจ้าหน้าที่ที่ล็อกอิน) */
function companyPeople_(p) {
  const { ev } = eventAuth_(p, false);
  const id = String(p.id || '').trim();
  const sh = ss_().getSheetByName(SHEET.REG);
  const people = [];
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, REG_HEADERS.length).getValues().forEach((r) => {
      if (String(r[R.EID]).trim() !== ev.id || String(r[R.ID]).trim() !== id) return;
      people.push({
        name: String(r[R.NAME]),
        position: String(r[R.POSITION]),
        email: String(r[R.EMAIL]),
        phone: normPhone_(r[R.PHONE]),
        channel: String(r[R.CHANNEL]),
        time: r[R.TIME] instanceof Date ? r[R.TIME].getTime() : 0,
      });
    });
  }
  return { people };
}

/**
 * สรุปบริษัทนอกรายชื่อลงแท็บ "นอกรายชื่อ" (สร้างให้อัตโนมัติ): 1 แถว = 1 บริษัทต่อ 1 รอบงาน
 * สร้างใหม่ทั้งแท็บจากแท็บ Registrations ทุกครั้งที่มีการเพิ่ม/ลบผู้เข้างานของบริษัทนอกรายชื่อ
 * ถ้าไม่ว่างภายในเวลาที่กำหนดจะข้ามไป (ครั้งถัดไปจะสร้างใหม่ให้ถูกต้อง)
 */
const OFF_HEADERS = ['EventID', 'รหัส (X-)', 'ชื่อบริษัท', 'จำนวนคน', 'ลงทะเบียนครั้งแรก', 'รายชื่อผู้เข้างาน'];

function syncOfflistSheet_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return;
  try {
    const ss = ss_();
    const reg = ss.getSheetByName(SHEET.REG);
    const groups = {};
    if (reg && reg.getLastRow() >= 2) {
      reg.getRange(2, 1, reg.getLastRow() - 1, REG_HEADERS.length).getValues().forEach((r) => {
        const id = String(r[R.ID]).trim();
        if (id.indexOf(OFFLIST_PREFIX) !== 0) return;
        const eid = String(r[R.EID]).trim();
        const time = r[R.TIME] instanceof Date ? r[R.TIME].getTime() : 0;
        const key = eid + '|' + id;
        const g = groups[key] || (groups[key] = { eid, id, name: String(r[R.COMPANY]).trim(), n: 0, first: 0, people: [] });
        g.n++;
        g.people.push(String(r[R.NAME]).trim());
        if (time && (!g.first || time < g.first)) { g.first = time; g.name = String(r[R.COMPANY]).trim() || g.name; }
      });
    }
    const list = Object.keys(groups).map((k) => groups[k]).sort((a, b) => (a.eid < b.eid ? -1 : a.eid > b.eid ? 1 : a.first - b.first));
    if (!list.length && !ss.getSheetByName(SHEET.OFF)) return; // ยังไม่เคยมีบริษัทนอกรายชื่อ ไม่ต้องสร้างแท็บ
    const sh = ensureSheet_(ss, SHEET.OFF, OFF_HEADERS);
    if (sh.getMaxColumns() < OFF_HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), OFF_HEADERS.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, OFF_HEADERS.length).setValues([OFF_HEADERS]); // แท็บรุ่นเก่ามี 5 คอลัมน์ ปรับหัวให้ตรง
    const maxRows = Math.max(sh.getMaxRows() - 1, 1);
    sh.getRange(2, 1, maxRows, OFF_HEADERS.length).clearContent();
    if (list.length) {
      const range = sh.getRange(2, 1, list.length, OFF_HEADERS.length);
      range.setNumberFormats(list.map(() => ['@', '@', '@', '0', 'dd/MM/yyyy HH:mm:ss', '@'])); // ข้อความล้วน ไม่ถูกตีเป็นสูตร
      range.setValues(list.map((g) => [g.eid, g.id, g.name, g.n, g.first ? new Date(g.first) : '', g.people.join(', ')]));
    }
    sh.setColumnWidth(1, 150);
    sh.setColumnWidth(3, 320);
    sh.setColumnWidth(6, 420);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
}

/** รายชื่อผู้เข้างานทั้งหมดของรอบงานนี้ สำหรับส่งออก Excel/PDF (เจ้าหน้าที่ที่ล็อกอิน ไม่รวมข้อมูลทดสอบ) */
function exportPeople_(p) {
  const { ev } = eventAuth_(p, false);
  const sh = ss_().getSheetByName(SHEET.REG);
  const people = [];
  if (sh && sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, REG_HEADERS.length).getValues().forEach((r) => {
      if (String(r[R.EID]).trim() !== ev.id) return;
      if (!String(r[R.NAME]).trim() || TEST_CHANNELS.indexOf(String(r[R.CHANNEL])) >= 0) return;
      people.push({
        time: r[R.TIME] instanceof Date ? r[R.TIME].getTime() : 0,
        id: String(r[R.ID]).trim(),
        company: String(r[R.COMPANY]).trim(),
        name: String(r[R.NAME]).trim(),
        position: String(r[R.POSITION]).trim(),
        email: String(r[R.EMAIL]).trim(),
        phone: normPhone_(r[R.PHONE]),
        channel: String(r[R.CHANNEL]).trim(),
      });
    });
  }
  return { people };
}

/** สร้างแท็บสำรองของแถวที่กำลังจะถูกล้าง (เฉพาะข้อมูลของรอบงานนี้) — ทุกคอลัมน์เป็นข้อความ ยกเว้นคอลัมน์วันที่ */
function backupRows_(name, headers, rows, dateCols) {
  const ss = ss_();
  const sh = ss.insertSheet(name);
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  const range = sh.getRange(2, 1, rows.length, headers.length);
  range.setNumberFormats(rows.map(() => headers.map((_, i) => (dateCols.indexOf(i) >= 0 ? 'dd/MM/yyyy HH:mm:ss' : '@'))));
  range.setValues(rows);
  return name;
}

/**
 * รีเซตข้อมูลของรอบงานนี้ (แอดมินของเขตนั้น): ล้างผู้เข้างานและการเช็คอินของรอบนี้เท่านั้น ไม่กระทบรอบ/เขตอื่น
 * สำรองสำเนาไว้เป็นแท็บใหม่ใน Sheet ก่อนล้างทุกครั้ง (กู้คืนได้) ไม่แตะรายชื่อบริษัท ผู้ใช้ รหัสงาน และแท็บ Log
 */
function resetRegistrations_(p) {
  const { user, ev } = eventAuth_(p, true);
  const eid = ev.id;
  if (String(p.confirm || '') !== 'RESET') throw new AppError('BAD_INPUT', 'ต้องพิมพ์ RESET เพื่อยืนยันการรีเซต');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  const ts = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss');
  const backups = [];
  let people = 0, companies = 0;
  const phones = [];
  try {
    const reg = regSheet_();
    const ck = sheet_(SHEET.CHECKINS);
    const regLast = reg.getLastRow();
    const ckLast = ck.getLastRow();
    const regVals = regLast < 2 ? [] : reg.getRange(2, 1, regLast - 1, REG_HEADERS.length).getValues();
    const ckVals = ckLast < 2 ? [] : ck.getRange(2, 1, ckLast - 1, CHECKIN_HEADERS.length).getValues();
    const regMine = regVals.filter((r) => String(r[R.EID]).trim() === eid);
    const ckMine = ckVals.filter((r) => String(r[K.EID]).trim() === eid);
    // สำรองก่อนล้าง
    if (regMine.length) backups.push(backupRows_(`สำรอง_ผู้เข้างาน_${eid}_${ts}`, REG_HEADERS, regMine, [0]));
    if (ckMine.length) backups.push(backupRows_(`สำรอง_บริษัท_${eid}_${ts}`, CHECKIN_HEADERS, ckMine, [4]));
    if (regMine.length) {
      const keep = regVals.filter((r) => String(r[R.EID]).trim() !== eid);
      regMine.forEach((r) => { const ph = normPhone_(r[R.PHONE]); if (ph) phones.push(phoneKey_(eid, ph)); });
      people = regMine.length;
      reg.getRange(2, 1, regLast - 1, REG_HEADERS.length).clearContent();
      if (keep.length) {
        keep.forEach((r) => { r[R.PHONE] = normPhone_(r[R.PHONE]); });
        const range = reg.getRange(2, 1, keep.length, REG_HEADERS.length);
        range.setNumberFormats(keep.map(() => REG_FORMATS));
        range.setValues(keep);
      }
    }
    if (ckMine.length) {
      const keep = ckVals.filter((r) => String(r[K.EID]).trim() !== eid);
      companies = ckMine.length;
      ck.getRange(2, 1, ckLast - 1, CHECKIN_HEADERS.length).clearContent();
      if (keep.length) {
        const range = ck.getRange(2, 1, keep.length, CHECKIN_HEADERS.length);
        range.setNumberFormats(keep.map(() => ['@', '@', '@', '0', 'dd/MM/yyyy HH:mm:ss', '@']));
        range.setValues(keep);
      }
    }
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  const cache = CacheService.getScriptCache();
  for (let i = 0; i < phones.length; i += 100) cache.removeAll(phones.slice(i, i + 100)); // removeAll รับได้ครั้งละ 100 คีย์
  dropListCache_(eid);
  syncOfflistSheet_();
  log_('RESET', { id: '', name: `รีเซตข้อมูล (ผู้เข้างาน ${people} คน, บริษัท ${companies})` }, people, user, eid);
  return { people, companies, backups };
}

/** ลบผู้เข้างาน 1 คน (ระบุด้วยบริษัท + เบอร์) กรณีกรอกผิด — เฉพาะในรอบงานนี้ */
function removePerson_(p) {
  const { user, ev } = eventAuth_(p, false, { write: true });
  const eid = ev.id;
  const id = String(p.id || '').trim();
  const phone = normPhone_(p.phone);
  const sh = regSheet_();
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  let removed;
  try {
    const last = sh.getLastRow();
    const values = last < 2 ? [] : sh.getRange(2, 1, last - 1, REG_HEADERS.length).getValues();
    const i = values.findIndex((r) => String(r[R.EID]).trim() === eid && String(r[R.ID]).trim() === id && normPhone_(r[R.PHONE]) === phone);
    if (i < 0) throw new AppError('NOT_FOUND', 'ไม่พบผู้เข้างานคนนี้ (อาจถูกลบไปแล้ว)');
    removed = values[i];
    sh.deleteRow(i + 2);
    SpreadsheetApp.flush();
  } finally {
    lock.releaseLock();
  }
  bumpListGen_();
  CacheService.getScriptCache().removeAll([phoneKey_(eid, phone), 'list_head_' + eid, 'reg_phones_' + eid]);
  if (id.indexOf(OFFLIST_PREFIX) === 0) syncOfflistSheet_();
  log_('REMOVE_PERSON', { id, name: String(removed[R.COMPANY]) }, 1, user, eid);
  return { removed: phone };
}

/** ลบข้อมูลทดสอบ (ช่องทาง TEST / LOADTEST) ออกจากแท็บ Registrations ทุกรอบ (เฉพาะแอดมินกลาง) */
function clearTestRegistrations() {
  const sh = regSheet_();
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const last = sh.getLastRow();
    if (last < 2) return { removed: 0, kept: 0 };
    const values = sh.getRange(2, 1, last - 1, REG_HEADERS.length).getValues();
    const isTest = (r) => TEST_CHANNELS.indexOf(String(r[R.CHANNEL])) >= 0;
    const keep = values.filter((r) => !isTest(r));
    const removedPhones = values.filter(isTest).map((r) => phoneKey_(String(r[R.EID]).trim(), r[R.PHONE]));
    const eids = {};
    values.filter(isTest).forEach((r) => { eids[String(r[R.EID]).trim()] = true; });
    sh.getRange(2, 1, last - 1, REG_HEADERS.length).clearContent();
    if (keep.length) {
      keep.forEach((r) => { r[R.PHONE] = normPhone_(r[R.PHONE]); });
      const range = sh.getRange(2, 1, keep.length, REG_HEADERS.length);
      range.setNumberFormats(keep.map(() => REG_FORMATS));
      range.setValues(keep);
    }
    bumpListGen_();
    const cache = CacheService.getScriptCache();
    for (let i = 0; i < removedPhones.length; i += 100) cache.removeAll(removedPhones.slice(i, i + 100));
    Object.keys(eids).forEach((eid) => cache.removeAll(['list_head_' + eid, 'reg_phones_' + eid]));
    return { removed: values.length - keep.length, kept: keep.length };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- Cache รายชื่อผู้ใช้ ----------
 * แก้ผ่านหน้า admin: มีผลทันที / แก้ Username หรือรหัสผ่านในแท็บ Users โดยตรง: มีผลภายใน 30 วินาที
 */
const USERS_TTL_SEC = 30;

function userValues_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('users');
  if (hit) return JSON.parse(hit);
  ensureUsersPasswordColumn_();
  const values = readUsers_().values.map((r) => [r[U.USERNAME], r[U.NAME], r[U.ROLE], r[U.ACTIVE], '', String(r[U.PASS] || ''), String(r[U.DISTRICTS] || '')]);
  cache.put('users', JSON.stringify(values), USERS_TTL_SEC);
  return values;
}

function invalidateUsers_() {
  CacheService.getScriptCache().remove('users');
}

function toUser_(r) {
  const active = r[U.ACTIVE];
  return {
    username: String(r[U.USERNAME]).trim(),
    name: String(r[U.NAME]).trim() || String(r[U.USERNAME]).trim(),
    role: String(r[U.ROLE]).trim().toLowerCase() === 'admin' ? 'admin' : 'staff',
    active: active === true || String(active).toUpperCase() === 'TRUE',
    districts: parseDistricts_(r[U.DISTRICTS]),
  };
}

/** "ALL" = ทุกเขต, ไม่เช่นนั้นเป็นรหัสเขตคั่นด้วย , หรือเว้นวรรค — ว่าง = ยังไม่ได้กำหนดเขต (เข้าถึงข้อมูลของเขตใดไม่ได้) */
function parseDistricts_(v) {
  const list = String(v == null ? '' : v).toUpperCase().split(/[\s,;]+/).filter(Boolean);
  return list.indexOf('ALL') >= 0 ? ['ALL'] : list;
}

/** ตรวจรายการเขตที่แอดมินส่งมา (array หรือข้อความ) ให้เหลือเฉพาะเขตที่มีจริง คืนข้อความสำหรับเก็บในชีต */
function normDistricts_(v) {
  const list = Array.isArray(v) ? v.map(String) : parseDistricts_(v);
  const up = list.map((x) => x.trim().toUpperCase()).filter(Boolean);
  if (up.indexOf('ALL') >= 0) return 'ALL';
  const valid = readDistricts_().map((d) => d.id);
  const bad = up.filter((x) => valid.indexOf(x) < 0);
  if (bad.length) throw new AppError('BAD_INPUT', 'ไม่พบเขต: ' + bad.join(', '));
  if (!up.length) throw new AppError('BAD_INPUT', 'กรุณาเลือกเขตอย่างน้อย 1 เขต หรือ "ทุกเขต"');
  return up.filter((x, i) => up.indexOf(x) === i).join(',');
}

function findUser_(values, username) {
  const key = String(username || '').trim().toLowerCase();
  return values.findIndex((r) => String(r[U.USERNAME]).trim().toLowerCase() === key);
}

function toHex_(bytes) {
  return bytes.map((b) => ('0' + (b & 0xff).toString(16)).slice(-2)).join('');
}

/** เก็บรหัสผ่านแบบ salt$hash (SHA-256 วนซ้ำ) ไม่เก็บรหัสจริง */
function hashPassword_(password, salt) {
  salt = salt || Utilities.getUuid().replace(/-/g, '');
  let h = salt + ':' + password;
  for (let i = 0; i < PW_ROUNDS; i++) {
    h = toHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + password, Utilities.Charset.UTF_8));
  }
  return salt + '$' + h;
}

const HASH_RE = /^[0-9a-f]{32}\$[0-9a-f]{64}$/;

/**
 * รหัสผ่านเก็บเป็นตัวอักษรธรรมดาในแท็บ Users คอลัมน์ "รหัสผ่าน" (แก้ใน Sheet ได้โดยตรง)
 * ถ้าค่าเป็นรูปแบบเข้ารหัสเดิม (salt$hash) ยังตรวจได้ จนกว่าจะพิมพ์รหัสใหม่ทับ
 */
function checkPassword_(password, stored) {
  stored = String(stored == null ? '' : stored).trim();
  password = String(password == null ? '' : password).trim();
  if (!stored || !password) return false;
  if (HASH_RE.test(stored)) return hashPassword_(password, stored.split('$')[0]) === stored;
  return password === stored;
}

/** ครั้งแรกหลังอัปเดต: แสดงคอลัมน์รหัสผ่าน ตั้งหัวคอลัมน์ และตั้งเป็นข้อความ (เลข 0 นำหน้าไม่หาย) */
function ensureUsersPasswordColumn_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('USERS_PW_PLAIN') === '1') return;
  const sh = ss_().getSheetByName(SHEET.USERS);
  const col = U.PASS + 1;
  sh.getRange(1, col).setValue('รหัสผ่าน').setFontWeight('bold').setBackground('#1f3b57').setFontColor('#ffffff');
  sh.getRange(2, col, Math.max(sh.getMaxRows() - 1, 1), 1).setNumberFormat('@');
  sh.showColumns(col);
  props.setProperty('USERS_PW_PLAIN', '1');
}

function validPassword_(pw) {
  pw = String(pw || '');
  if (pw.length < PW_MIN || pw.length > 64) throw new AppError('BAD_INPUT', `รหัสผ่านต้องยาว ${PW_MIN}–64 ตัวอักษร`);
  return pw;
}

function randomPassword_() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Date.now());
  let out = '';
  for (let i = 0; i < 10; i++) out += chars[(bytes[i] & 0xff) % chars.length];
  return out;
}

/**
 * รันใน Apps Script editor: สร้างรหัสผ่านสุ่มให้ทุกบัญชีที่ยังไม่มีรหัส แล้วแสดงใน Execution log
 * (จดรหัสไว้แจกเจ้าหน้าที่ แอดมินเปลี่ยนรหัสภายหลังได้ที่หน้าจัดการผู้ใช้)
 */
function initPasswords() {
  const { sh, values } = readUsers_();
  PropertiesService.getScriptProperties().deleteProperty('USERS_PW_PLAIN');
  ensureUsersPasswordColumn_();
  const out = [];
  values.forEach((r, i) => {
    const username = String(r[U.USERNAME]).trim();
    if (!username || String(r[U.PASS] || '')) return;
    const pw = randomPassword_();
    sh.getRange(i + 2, U.PASS + 1).setValue(pw);
    out.push(`${username}  →  ${pw}`);
  });
  invalidateUsers_();
  Logger.log(out.length ? 'รหัสผ่านใหม่ (จดไว้แล้วปิดหน้านี้):\n' + out.join('\n') : 'ทุกบัญชีมีรหัสผ่านแล้ว');
}

function login_(p) {
  const username = String(p.username || '').trim();
  const password = String(p.password || '');

  const values = userValues_();
  const i = username ? findUser_(values, username) : -1;
  const user = i >= 0 ? toUser_(values[i]) : null;
  const stored = i >= 0 ? String(values[i][U.PASS] || '') : '';
  // ข้อความเดียวกันทุกกรณี (ไม่บอกว่าชื่อผู้ใช้มีอยู่จริง/ยังไม่มีรหัส/ถูกปิด)
  if (!user || !user.active || !checkPassword_(password, stored)) {
    throw new AppError('LOGIN_FAILED', 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง หรือบัญชีถูกปิดการใช้งาน');
  }
  const token = Utilities.getUuid();
  const pv = pwVersion_(user.username);
  if (pv) setPwVersion_(user.username, pv); // ต่ออายุตัวบันทึกเวอร์ชันรหัสผ่านให้อยู่นานกว่าเซสชันนี้
  CacheService.getScriptCache().put('s_' + token, JSON.stringify({ u: user.username, g: SESSION_GEN, pv }), SESSION_TTL_SEC);
  return { token, user };
}

/** ตรวจ token และสถานะผู้ใช้ล่าสุด (ถ้าถูกปิด/ลบ จะใช้งานต่อไม่ได้) */
function auth_(token, needAdmin) {
  const raw = token && CacheService.getScriptCache().get('s_' + token);
  let sess = null;
  try { sess = raw ? JSON.parse(raw) : null; } catch (e) { sess = null; }
  // session รุ่นก่อนมีรหัสผ่าน (เก็บเป็นชื่อผู้ใช้เปล่า ๆ) ใช้ไม่ได้แล้ว
  if (!sess || sess.g !== SESSION_GEN) throw new AppError('SESSION_EXPIRED', 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่');
  const values = userValues_();
  const i = findUser_(values, sess.u);
  const user = i >= 0 ? toUser_(values[i]) : null;
  if (!user || !user.active) {
    CacheService.getScriptCache().remove('s_' + token);
    throw new AppError('SESSION_EXPIRED', 'บัญชีนี้ถูกปิดการใช้งาน');
  }
  // เปลี่ยน/รีเซตรหัสผ่านแล้ว: เซสชันที่ล็อกอินก่อนหน้านั้นใช้ต่อไม่ได้ (เทียบ "เวอร์ชันรหัสผ่าน" ไม่ใช้เวลา จึงไม่พลาดในมิลลิวินาทีเดียวกัน)
  if ((sess.pv || '') !== pwVersion_(user.username)) {
    CacheService.getScriptCache().remove('s_' + token);
    throw new AppError('SESSION_EXPIRED', 'รหัสผ่านถูกเปลี่ยน กรุณาเข้าสู่ระบบใหม่');
  }
  if (needAdmin && user.role !== 'admin') throw new AppError('FORBIDDEN', 'ต้องเป็นผู้ดูแลระบบ');
  // 'central' = แอดมินกลาง (admin ที่ได้สิทธิ์ทุกเขต): จัดการผู้ใช้และการตั้งค่าที่ข้ามเขต
  if (needAdmin === 'central' && user.districts.indexOf('ALL') < 0) {
    throw new AppError('FORBIDDEN', 'ต้องเป็นผู้ดูแลระบบส่วนกลาง (สิทธิ์ทุกเขต)');
  }
  return user;
}

const isCentral_ = (u) => u.districts.indexOf('ALL') >= 0;

/**
 * แอดมินกลางจัดการได้ทุกคน · แอดมินเขตจัดการได้เฉพาะ "เจ้าหน้าที่" ที่เขตทั้งหมดของคนนั้นอยู่ในเขตของแอดมิน
 * (ไม่รวมแอดมิน, คนที่มีสิทธิ์ทุกเขต, หรือคนที่ยังไม่กำหนดเขต)
 */
function canManageUser_(me, target) {
  if (isCentral_(me)) return true;
  return target.role === 'staff'
    && target.districts.length > 0
    && target.districts.indexOf('ALL') < 0
    && target.districts.every((d) => me.districts.indexOf(d) >= 0);
}

/** เขตที่กำหนดให้ผู้ใช้ใหม่/ที่แก้ไข: แอดมินเขตกำหนดได้เฉพาะเขตของตัวเอง (และห้าม "ทุกเขต") */
function checkAssignable_(me, districts) {
  if (isCentral_(me)) return;
  const list = parseDistricts_(districts);
  if (list.indexOf('ALL') >= 0 || list.some((d) => me.districts.indexOf(d) < 0)) {
    throw new AppError('FORBIDDEN', 'กำหนดได้เฉพาะเขตที่คุณดูแล');
  }
}

const pwVerKey_ = (username) => 'pwv_' + String(username).trim().toLowerCase();
const pwVersion_ = (username) => CacheService.getScriptCache().get(pwVerKey_(username)) || '';
const setPwVersion_ = (username, v) => CacheService.getScriptCache().put(pwVerKey_(username), v, SESSION_TTL_SEC);

/** ผู้ใช้เปลี่ยนรหัสผ่านของตัวเอง (ต้องใส่รหัสเดิม) — เซสชันอื่นของบัญชีนี้ถูกเลิก คืน token ใหม่ให้เครื่องที่เปลี่ยน */
function changePassword_(p) {
  const me = auth_(p.token, false);
  const oldPw = String(p.oldPassword || '');
  const pw = validPassword_(p.newPassword);
  if (pw === oldPw) throw new AppError('BAD_INPUT', 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม');
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  let token;
  try {
    const { sh, values } = readUsers_();
    const i = findUser_(values, me.username);
    if (i < 0) throw new AppError('NOT_FOUND', 'ไม่พบผู้ใช้');
    if (!checkPassword_(oldPw, String(values[i][U.PASS] || ''))) {
      throw new AppError('WRONG_PASSWORD', 'รหัสผ่านเดิมไม่ถูกต้อง');
    }
    sh.getRange(i + 2, U.PASS + 1).setNumberFormat('@').setValue(pw);
    invalidateUsers_();
    const pv = Utilities.getUuid();
    setPwVersion_(me.username, pv);
    token = Utilities.getUuid();
    CacheService.getScriptCache().remove('s_' + p.token);
    CacheService.getScriptCache().put('s_' + token, JSON.stringify({ u: me.username, g: SESSION_GEN, pv }), SESSION_TTL_SEC);
  } finally {
    lock.releaseLock();
  }
  return { token };
}

/** แอดมินตั้ง/รีเซ็ตรหัสผ่านของผู้ใช้ */
function setPassword_(p) {
  const me = auth_(p.token, true);
  const pw = validPassword_(p.password);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw new AppError('BUSY', 'ระบบไม่ว่าง กรุณาลองอีกครั้ง');
  try {
    const { sh, values } = readUsers_();
    const i = findUser_(values, p.username);
    if (i < 0) throw new AppError('NOT_FOUND', 'ไม่พบผู้ใช้');
    if (!canManageUser_(me, toUser_(values[i]))) throw new AppError('FORBIDDEN', 'ไม่มีสิทธิ์จัดการผู้ใช้นี้');
    sh.getRange(i + 2, U.PASS + 1).setNumberFormat('@').setValue(pw);
    invalidateUsers_();
    // บังคับให้เจ้าของบัญชีล็อกอินใหม่ด้วยรหัสใหม่ (ถ้าแอดมินตั้งรหัสให้ตัวเอง เครื่องนี้ต้องล็อกอินใหม่ด้วย)
    setPwVersion_(toUser_(values[i]).username, Utilities.getUuid());
  } finally {
    lock.releaseLock();
  }
  return listUsers_(p);
}

function listUsers_(p) {
  const me = auth_(p.token, true);
  const { values } = readUsers_();
  return {
    users: values
      .map((r) => Object.assign(toUser_(r), { hasPassword: !!String(r[U.PASS] || '') }))
      .filter((u) => u.username && canManageUser_(me, u)),
    districts: isCentral_(me) ? readDistricts_() : readDistricts_().filter((d) => me.districts.indexOf(d.id) >= 0),
    central: isCentral_(me),
    // ลิงก์ Google Sheet ให้เฉพาะแอดมินกลาง — เขตอื่นต้องไม่เห็นที่อยู่ของฐานข้อมูล
    sheetUrl: isCentral_(me) ? ss_().getUrl() : '',
  };
}

function addUser_(p) {
  const me = auth_(p.token, true);
  const username = String(p.username || '').trim();
  const name = String(p.name || '').trim() || username;
  const role = p.role === 'admin' && isCentral_(me) ? 'admin' : 'staff'; // แอดมินเขตสร้างได้เฉพาะเจ้าหน้าที่
  if (!USERNAME_RE.test(username)) {
    throw new AppError('BAD_INPUT', 'Username ใช้ได้เฉพาะ a-z, 0-9, . _ - ความยาว 2–30 ตัว');
  }
  const pw = validPassword_(p.password);
  const districts = normDistricts_(p.districts);
  checkAssignable_(me, districts);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const { sh, values } = readUsers_();
    if (findUser_(values, username) >= 0) throw new AppError('DUPLICATE', 'มี Username นี้อยู่แล้ว');
    sh.appendRow([username, name, role, true, new Date(), pw, districts]);
    const row = sh.getLastRow();
    sh.getRange(row, U.PASS + 1).setNumberFormat('@').setValue(pw);
    sh.getRange(row, U.DISTRICTS + 1).setNumberFormat('@').setValue(districts);
    sh.getRange(row, U.ACTIVE + 1).insertCheckboxes().check();
    invalidateUsers_();
  } finally {
    lock.releaseLock();
  }
  return listUsers_(p);
}

function updateUser_(p) {
  const me = auth_(p.token, true);
  const central = isCentral_(me);
  const newDistricts = p.districts === undefined ? null : normDistricts_(p.districts);
  if (newDistricts !== null) checkAssignable_(me, newDistricts);
  if (!central && (p.role === 'admin')) throw new AppError('FORBIDDEN', 'แอดมินเขตตั้งสิทธิ์เป็นผู้ดูแลระบบไม่ได้');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const { sh, values } = readUsers_();
    const i = findUser_(values, p.username);
    if (i < 0) throw new AppError('NOT_FOUND', 'ไม่พบผู้ใช้');
    if (!canManageUser_(me, toUser_(values[i]))) throw new AppError('FORBIDDEN', 'ไม่มีสิทธิ์จัดการผู้ใช้นี้');
    const isSelf = toUser_(values[i]).username.toLowerCase() === me.username.toLowerCase();
    if (isSelf && (p.active === false || p.role === 'staff' || (newDistricts !== null && newDistricts !== 'ALL'))) {
      throw new AppError('FORBIDDEN', 'ไม่สามารถปิด ลดสิทธิ์ หรือจำกัดเขตของบัญชีตัวเองได้');
    }
    if (typeof p.name === 'string' && p.name.trim()) sh.getRange(i + 2, U.NAME + 1).setValue(p.name.trim());
    if (p.role === 'admin' || p.role === 'staff') sh.getRange(i + 2, U.ROLE + 1).setValue(p.role);
    if (typeof p.active === 'boolean') sh.getRange(i + 2, U.ACTIVE + 1).setValue(p.active);
    if (newDistricts !== null) sh.getRange(i + 2, U.DISTRICTS + 1).setNumberFormat('@').setValue(newDistricts);
    invalidateUsers_();
  } finally {
    lock.releaseLock();
  }
  return listUsers_(p);
}

function deleteUser_(p) {
  const me = auth_(p.token, true);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const { sh, values } = readUsers_();
    const i = findUser_(values, p.username);
    if (i < 0) throw new AppError('NOT_FOUND', 'ไม่พบผู้ใช้');
    if (!canManageUser_(me, toUser_(values[i]))) throw new AppError('FORBIDDEN', 'ไม่มีสิทธิ์จัดการผู้ใช้นี้');
    if (toUser_(values[i]).username.toLowerCase() === me.username.toLowerCase()) {
      throw new AppError('FORBIDDEN', 'ไม่สามารถลบบัญชีของตัวเองได้');
    }
    sh.deleteRow(i + 2);
    invalidateUsers_();
  } finally {
    lock.releaseLock();
  }
  return listUsers_(p);
}
