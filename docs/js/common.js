/* ฟังก์ชันใช้ร่วมกันทุกหน้า: เรียก API, session, ค้นหา, toast */
(function () {
  const cfg = window.APP_CONFIG;
  const SESSION_KEY = 'solar_people_session';

  class ApiError extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  function assertConfigured() {
    if (!cfg.API_URL || cfg.API_URL.includes('PASTE_')) {
      throw new ApiError('NO_CONFIG', 'ยังไม่ได้ตั้งค่า API_URL ในไฟล์ js/config.js');
    }
  }

  async function parse(res) {
    let j;
    try {
      j = await res.json();
    } catch (e) {
      throw new ApiError('BAD_RESPONSE', 'เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง (ตรวจสอบการ Deploy Web App)');
    }
    if (!j.ok) {
      // รอบงานที่เลือกไว้ใช้ไม่ได้แล้ว (ถูกลบ / สิทธิ์เขตเปลี่ยน) → ล้างค่าที่จำไว้แล้วให้เลือกใหม่
      if ((j.code === 'NO_EVENT' || j.code === 'FORBIDDEN_EVENT') && !window.APP_PUBLIC && !window.APP_NO_EVENT_REDIRECT && eventStore.get()) {
        eventStore.clear();
        setTimeout(() => { location.replace('select.html'); }, 1200);
      }
      throw new ApiError(j.code, j.error || 'เกิดข้อผิดพลาด');
    }
    return j.data;
  }

  const api = {
    async get(action, params = {}) {
      assertConfigured();
      const url = new URL(cfg.API_URL);
      url.searchParams.set('action', action);
      Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
      url.searchParams.set('_', Date.now());
      let res;
      try {
        res = await fetch(url.toString(), { cache: 'no-store' });
      } catch (e) {
        throw new ApiError('NETWORK', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ต');
      }
      return parse(res);
    },
    // ใช้ text/plain เพื่อไม่ให้เบราว์เซอร์ส่ง CORS preflight (Apps Script ไม่รองรับ OPTIONS)
    async post(action, payload = {}) {
      assertConfigured();
      // ส่งรอบงานที่เลือกไว้ (e) ไปกับทุกคำสั่งโดยอัตโนมัติ (หน้าสาธารณะส่ง e จาก QR เอง)
      const cur = window.APP_PUBLIC ? null : eventStore.get();
      const body = Object.assign({ action }, cur && payload.e === undefined ? { e: cur.id } : {}, payload);
      let res;
      try {
        res = await fetch(cfg.API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(body),
        });
      } catch (e) {
        throw new ApiError('NETWORK', 'เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ ตรวจสอบอินเทอร์เน็ต');
      }
      return parse(res);
    },
  };

  const session = {
    get() {
      try {
        return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      } catch (e) {
        return null;
      }
    },
    set(s) {
      try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (e) { /* private mode */ }
    },
    clear() {
      try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
    },
  };

  /* ---------- รอบงาน (เขต + วันที่) ที่เลือกใช้อยู่ ----------
   * เก็บในเครื่อง { id, d, dn, date, status } — เซิร์ฟเวอร์ตรวจสิทธิ์ซ้ำทุกคำสั่ง ค่านี้ใช้แค่จำว่าเลือกอะไรไว้
   */
  const EVENT_KEY = 'solar_people_event';
  const eventStore = {
    get() {
      try { return JSON.parse(localStorage.getItem(EVENT_KEY) || 'null'); } catch (e) { return null; }
    },
    set(ev) {
      try { localStorage.setItem(EVENT_KEY, JSON.stringify(ev)); } catch (e) { /* private mode */ }
      if (window.App && window.App.list) window.App.list.current = null;
    },
    clear() {
      try { localStorage.removeItem(EVENT_KEY); } catch (e) { /* ignore */ }
      if (window.App && window.App.list) window.App.list.current = null;
    },
  };

  const thaiDateFmt = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  /** '2026-12-15' → '15 ธ.ค. 2569' */
  function fmtDate(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    return m ? thaiDateFmt.format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : String(ymd || '');
  }
  function todayYmd() {
    return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Bangkok' });
  }
  function eventLabel(ev) {
    return ev ? `${ev.dn || ev.d} · ${fmtDate(ev.date)}` : '';
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // ค้นหาแบบไม่สนตัวพิมพ์/ช่องว่าง และไม่สนคำนำหน้า เช่น บริษัท, จำกัด, (มหาชน)
  function normalize(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/บริษัท|บจก\.?|จำกัด|\(มหาชน\)|มหาชน/g, '')
      .replace(/[\s.,()\-]/g, '');
  }

  // ค้นหาจากชื่อบริษัท หรือ PEA No. (พิมพ์ "P00024", "00024" หรือ "24" ก็ได้)
  function matches(company, query) {
    const raw = String(query || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!raw) return true;
    const id = String(company.id).toLowerCase();
    if (id.includes(raw)) return true;
    if (/^\d+$/.test(raw) && id.replace(/\D/g, '').replace(/^0+/, '').includes(raw.replace(/^0+/, '') || '0')) return true;
    const q = normalize(query);
    if (!q) return String(company.name).toLowerCase().replace(/\s+/g, '').includes(raw); // เช่น พิมพ์แค่ "บริษัท"
    return normalize(company.name).includes(q);
  }

  const timeFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Bangkok' });
  const fullFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Bangkok' });

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? String(iso) : timeFmt.format(d) + ' น.';
  }
  function fmtClock(d) {
    return fullFmt.format(d || new Date());
  }

  function toast(message, type = 'info') {
    let wrap = document.querySelector('.toasts');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'toasts';
      wrap.setAttribute('role', 'status');
      wrap.setAttribute('aria-live', 'polite');
      document.body.appendChild(wrap);
    }
    const el = document.createElement('div');
    el.className = 'toast toast-' + type;
    el.textContent = message;
    wrap.appendChild(el);
    setTimeout(() => el.classList.add('out'), 3200);
    setTimeout(() => el.remove(), 3600);
  }

  // ดึงข้อมูลซ้ำเป็นช่วง ๆ หยุดเมื่อแท็บถูกซ่อน และดึงทันทีเมื่อกลับมา
  function poll(fn, ms) {
    let timer = null;
    let running = false; // กันเรียกซ้อน (เช่น สลับแท็บระหว่างโหลด) ที่ทำให้เกิด timer ซ้ำและยิงเซิร์ฟเวอร์เป็นสองเท่า
    const tick = async () => {
      if (running) return;
      running = true;
      clearTimeout(timer);
      try {
        if (!document.hidden) {
          try { await fn(); } catch (e) { /* แสดงผลใน fn แล้ว */ }
        }
      } finally {
        running = false;
        timer = setTimeout(tick, ms);
      }
    };
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    tick();
    return { now: tick };
  }

  // ใส่ชื่อหน่วยงาน/ชื่องานบนแถบหัวเว็บทุกหน้า
  document.addEventListener('DOMContentLoaded', () => {
    const org = document.getElementById('orgName');
    if (org) org.textContent = cfg.ORG_NAME || '';
    const ev = document.getElementById('eventName');
    if (ev && !ev.dataset.fixed) {
      // แต่ละวลีไม่ตัดกลางคำ ตัดบรรทัดได้เฉพาะที่เว้นวรรค
      ev.innerHTML = String(cfg.EVENT_NAME).split(/\s+/).map((w) => `<b class="nw">${escapeHtml(w)}</b>`).join(' ');
    }
  });

  /* ---------- รายชื่อบริษัท ----------
   * - ส่งเวอร์ชันล่าสุด (v) ไปด้วย ถ้าข้อมูลไม่เปลี่ยน เซิร์ฟเวอร์ตอบสั้น ๆ ไม่ต้องโหลดทั้งก้อน
   * - เก็บ snapshot ไว้ในเครื่อง เปิดหน้ามาแสดงผลได้ทันทีระหว่างรอข้อมูลใหม่
   */
  const SNAP_KEY = 'solar_people_snapshot_v3'; // + '_' + EventID (แต่ละรอบงานมี snapshot ของตัวเอง ไม่ปนกัน)
  const snapKey = () => { const e = eventStore.get(); return e ? SNAP_KEY + '_' + e.id : null; };

  function expand(r) {
    return {
      v: r.v,
      companies: r.d.c.map((x) => ({
        id: x[0], name: x[1], mt: x[2], arrived: !!x[3], count: x[4], time: x[5] || 0, by: x[6],
        staff: x[7] == null ? !!x[3] : !!x[7], // เจ้าหน้าที่เช็คอินให้
        self: x[8] || 0, // จำนวนคนที่ลงทะเบียนเอง
      })),
      // บริษัทนอกรายชื่อ (ผู้เข้างานกรอกชื่อบริษัทเอง) แยกจากรายชื่อหลัก
      offlist: (r.d.x || []).map((x) => ({
        id: x[0], name: x[1], mt: '', arrived: true, count: x[2], time: x[3] || 0,
        by: 'นอกรายชื่อ', staff: false, self: x[2], offlist: true,
      })),
      summary: r.d.s,
    };
  }

  function summarize(companies) {
    const arrived = companies.filter((c) => c.arrived);
    return {
      total: companies.length,
      arrived: arrived.length,
      remaining: companies.length - arrived.length,
      people: arrived.reduce((s, c) => s + (c.count || 0), 0),
    };
  }

  const list = {
    current: null,
    snapshot() {
      this.current = null;
      try {
        const key = snapKey();
        const raw = key && localStorage.getItem(key);
        if (raw) this.current = expand(JSON.parse(raw));
      } catch (e) { this.current = null; }
      return this.current;
    },
    /** รับผลจาก API (list/checkin/undo/setCount) คืนค่า true ถ้าข้อมูลเปลี่ยน */
    accept(r) {
      if (r.same && this.current) return false;
      this.current = expand(r);
      try { const key = snapKey(); if (key) localStorage.setItem(key, JSON.stringify(r)); } catch (e) { /* ignore */ }
      return true;
    },
    // รายชื่อของรอบงานต้องล็อกอิน (แต่ละเขตเห็นเฉพาะรอบของตัวเอง)
    async refresh() {
      const s = session.get();
      if (!s || !s.token) throw new ApiError('SESSION_EXPIRED', 'กรุณาเข้าสู่ระบบ');
      return this.accept(await api.post('list', Object.assign({ token: s.token }, this.current ? { v: this.current.v } : {})));
    },
  };

  /* ---------- แถบแสดงรอบงานที่ใช้อยู่ (ทุกหน้าของเจ้าหน้าที่) ---------- */
  function renderEventBar() {
    const old = document.querySelector('.event-bar');
    if (old) old.remove();
    const top = document.querySelector('.topbar');
    if (!top || window.APP_PUBLIC || window.APP_NO_EVENT_BAR) return;
    const s = session.get();
    const ev = eventStore.get();
    if (!s || !s.token || !ev) return;
    const bar = document.createElement('div');
    bar.className = 'event-bar no-print';
    const today = todayYmd();
    const when = ev.date === today ? '<span class="eb-tag ok">วันนี้</span>'
      : `<span class="eb-tag warn">${ev.date < today ? 'ย้อนหลัง' : 'ล่วงหน้า'}</span>`;
    bar.innerHTML = `<div class="wrap"><span class="eb-main">📍 <b>${escapeHtml(ev.dn || ev.d)}</b> · วันที่ <b>${escapeHtml(fmtDate(ev.date))}</b></span>${when}`
      + `<span class="eb-note">ข้อมูลที่บันทึกจะเป็นของรอบนี้</span><a class="eb-change" href="select.html">เปลี่ยนเขต / วันที่</a></div>`;
    if (ev.date !== today) bar.classList.add('off-day');
    top.insertAdjacentElement('afterend', bar);
  }
  document.addEventListener('DOMContentLoaded', renderEventBar);

  /* ---------- ตรวจข้อมูลผู้เข้างาน (ใช้ร่วมกันทุกหน้า ให้ตรงกับฝั่งเซิร์ฟเวอร์ใน gas/Code.js) ---------- */
  const validate = {
    PHONE_MSG: 'เบอร์โทรศัพท์ต้องขึ้นต้นด้วย 0 และมี 9–10 หลัก',
    EMAIL_MSG: 'รูปแบบอีเมลไม่ถูกต้อง',
    /** คืนเบอร์ที่เหลือแต่ตัวเลข หรือ null ถ้าไม่ถูกต้อง */
    phone(v) {
      let d = String(v || '').replace(/\D/g, '');
      if (d.startsWith('66') && d.length === 11) d = '0' + d.slice(2); // +66 81 234 5678 (เหมือนฝั่งเซิร์ฟเวอร์)
      return /^0\d{8,9}$/.test(d) ? d : null;
    },
    email(v) {
      return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v || '').trim());
    },
  };

  /** ส่งซ้ำอัตโนมัติเมื่อเซิร์ฟเวอร์ตอบ BUSY (ยังไม่ได้บันทึก จึงปลอดภัย) */
  async function postRetry(action, payload, onRetry, tries = 3) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await api.post(action, payload);
      } catch (err) {
        if (err.code !== 'BUSY' || attempt >= tries) throw err;
        if (onRetry) onRetry(attempt);
        await new Promise((ok) => setTimeout(ok, 1500 * attempt + Math.random() * 1000));
      }
    }
  }

  /* ---------- PWA: ติดตั้งเป็นแอป + แจ้งสถานะออฟไลน์ ---------- */
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* ไม่มี SW ก็ใช้งานได้ตามปกติ */ });
    });
  }

  function updateOnline() {
    let bar = document.querySelector('.offline-bar');
    if (navigator.onLine) { if (bar) bar.hidden = true; return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'offline-bar';
      bar.setAttribute('role', 'status');
      bar.textContent = '⚠ ออฟไลน์ — แสดงข้อมูลล่าสุดที่โหลดไว้ การบันทึกจะทำได้เมื่อกลับมาออนไลน์';
      document.body.prepend(bar);
    }
    bar.hidden = false;
  }
  window.addEventListener('online', () => { updateOnline(); toast('กลับมาออนไลน์แล้ว', 'ok'); });
  window.addEventListener('offline', updateOnline);
  document.addEventListener('DOMContentLoaded', updateOnline);

  // ปุ่มออกจากระบบบนเมนู (หน้าอื่นนอกจากเช็คอิน): แสดงเมื่อมี session และกลับไปหน้าเข้าสู่ระบบเมื่อกด
  document.addEventListener('DOMContentLoaded', () => {
    const btn = document.querySelector('[data-global-logout]');
    if (!btn) return;
    const s = session.get();
    btn.hidden = !(s && s.token);
    btn.addEventListener('click', () => { session.clear(); eventStore.clear(); location.href = 'checkin.html'; });
  });

  // ลิงก์ "ผู้ดูแลระบบ" บนเมนู: เดิมมีแค่หน้าเช็คอิน ทำให้หน้าอื่นไม่เห็น — เพิ่มให้ทุกหน้าที่มีเมนูเมื่อผู้ใช้เป็นแอดมิน
  document.addEventListener('DOMContentLoaded', () => {
    const wrap = document.querySelector('.topbar .wrap');
    const s = session.get();
    if (!wrap || !s || !s.token || !s.user || s.user.role !== 'admin') return;
    if (wrap.querySelector('a[href="admin.html"]')) return; // หน้าเช็คอินมีลิงก์ของตัวเอง
    if (!eventStore.get()) return; // หน้าผู้ดูแลต้องมีรอบงานที่เลือกไว้
    const a = document.createElement('a');
    a.className = 'link';
    a.href = 'admin.html';
    a.textContent = 'ผู้ดูแลระบบ';
    const logout = wrap.querySelector('[data-global-logout]');
    if (logout) wrap.insertBefore(a, logout); else wrap.appendChild(a);
  });

  // ปุ่ม "เปลี่ยนรหัสผ่าน" บนเมนู (ทุกหน้าที่มีปุ่มออกจากระบบ): ผู้ใช้เปลี่ยนรหัสของตัวเองได้ ต้องใส่รหัสเดิม
  document.addEventListener('DOMContentLoaded', () => {
    const logout = document.querySelector('.topbar #logout, .topbar [data-global-logout]');
    if (!logout || document.getElementById('pwDialog')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'link';
    btn.id = 'pwOpen';
    btn.textContent = 'เปลี่ยนรหัสผ่าน';
    logout.parentNode.insertBefore(btn, logout);
    const sync = () => { btn.hidden = logout.hidden; };
    sync();
    new MutationObserver(sync).observe(logout, { attributes: true, attributeFilter: ['hidden'] });

    const dlg = document.createElement('dialog');
    dlg.id = 'pwDialog';
    dlg.innerHTML = `<form method="dialog" id="pwForm">
        <h3>เปลี่ยนรหัสผ่าน</h3>
        <p class="muted" style="margin:0 0 14px;font-size:.9rem">เปลี่ยนแล้วเครื่องอื่นที่ล็อกอินด้วยบัญชีนี้จะถูกออกจากระบบ</p>
        <div class="field"><label for="pwOld">รหัสผ่านเดิม</label><input id="pwOld" type="password" autocomplete="current-password" required></div>
        <div class="field"><label for="pwNew">รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)</label><input id="pwNew" type="password" autocomplete="new-password" required></div>
        <div class="field"><label for="pwNew2">ยืนยันรหัสผ่านใหม่</label><input id="pwNew2" type="password" autocomplete="new-password" required></div>
        <p class="error-text" id="pwError" role="alert"></p>
        <div class="actions">
          <button class="btn btn-ghost" type="button" id="pwCancel">ยกเลิก</button>
          <button class="btn btn-primary" type="submit" id="pwOk">บันทึก</button>
        </div>
      </form>`;
    document.body.appendChild(dlg);
    const $q = (id) => document.getElementById(id);
    btn.addEventListener('click', () => {
      $q('pwForm').reset();
      $q('pwError').textContent = '';
      dlg.showModal();
      $q('pwOld').focus();
    });
    $q('pwCancel').addEventListener('click', () => dlg.close());
    $q('pwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const s = session.get();
      if (!s || !s.token) { dlg.close(); location.href = 'checkin.html'; return; }
      const oldPassword = $q('pwOld').value, newPassword = $q('pwNew').value;
      if (newPassword.length < 6) { $q('pwError').textContent = 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 6 ตัวอักษร'; return; }
      if (newPassword !== $q('pwNew2').value) { $q('pwError').textContent = 'รหัสผ่านใหม่และช่องยืนยันไม่ตรงกัน'; return; }
      if (newPassword === oldPassword) { $q('pwError').textContent = 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิม'; return; }
      const ok = $q('pwOk');
      ok.disabled = true;
      $q('pwError').textContent = '';
      try {
        const r = await api.post('changePassword', { token: s.token, oldPassword, newPassword });
        session.set(Object.assign({}, s, { token: r.token })); // เครื่องนี้ใช้ token ใหม่ต่อได้เลย
        dlg.close();
        toast('เปลี่ยนรหัสผ่านแล้ว', 'ok');
      } catch (err) {
        if (err.code === 'SESSION_EXPIRED') { session.clear(); eventStore.clear(); dlg.close(); location.href = 'checkin.html'; return; }
        $q('pwError').textContent = err.message;
      } finally {
        ok.disabled = false;
      }
    });
  });

  /** หน้าของเจ้าหน้าที่: ต้องมีรอบงานที่เลือกไว้ ไม่มี → ไปหน้าเลือกเขต/วันที่ (คืน null) */
  function requireEvent() {
    const ev = eventStore.get();
    if (!ev) { location.replace('select.html'); return null; }
    return ev;
  }

  /* ---------- ปฏิทินเลือกวันที่ (ภาษาไทย / พ.ศ.) ----------
   * แทน <input type="date"> ของเบราว์เซอร์ที่แสดงเป็น ค.ศ. — ค่าจริงยังเก็บเป็น yyyy-MM-dd ใน input (เปลี่ยนเป็น hidden)
   */
  const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const TH_DOW = ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'];
  const TH_DOW_FULL = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];
  const pad2 = (n) => ('0' + n).slice(-2);

  /** '2026-12-15' → 'จันทร์ 15 ธันวาคม พ.ศ. 2569' */
  function fmtDateLong(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
    if (!m) return '';
    const dow = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
    return `${TH_DOW_FULL[dow]} ${+m[3]} ${TH_MONTHS[+m[2] - 1]} พ.ศ. ${+m[1] + 543}`;
  }

  function datePicker(input) {
    input.type = 'hidden';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dp-btn';
    const pop = document.createElement('div');
    pop.className = 'dp-pop';
    pop.hidden = true;
    input.insertAdjacentElement('afterend', btn);
    btn.insertAdjacentElement('afterend', pop);
    const today = todayYmd();
    let view = null; // { y, m } m = 0-11

    function label() {
      btn.textContent = input.value ? '📅 ' + fmtDateLong(input.value) : '📅 เลือกวันที่';
    }
    function render() {
      const first = new Date(Date.UTC(view.y, view.m, 1)).getUTCDay();
      const days = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
      let cells = TH_DOW.map((d) => `<span class="dp-dow">${d}</span>`).join('');
      for (let i = 0; i < first; i++) cells += '<span></span>';
      for (let d = 1; d <= days; d++) {
        const ymd = `${view.y}-${pad2(view.m + 1)}-${pad2(d)}`;
        cells += `<button type="button" class="dp-day${ymd === input.value ? ' sel' : ''}${ymd === today ? ' today' : ''}" data-d="${ymd}">${d}</button>`;
      }
      pop.innerHTML = `<div class="dp-head">
          <button type="button" data-nav="-12" aria-label="ปีก่อน">«</button>
          <button type="button" data-nav="-1" aria-label="เดือนก่อน">‹</button>
          <b>${TH_MONTHS[view.m]} ${view.y + 543}</b>
          <button type="button" data-nav="1" aria-label="เดือนถัดไป">›</button>
          <button type="button" data-nav="12" aria-label="ปีถัดไป">»</button>
        </div>
        <div class="dp-grid">${cells}</div>
        <div class="dp-foot"><button type="button" data-today="1">วันนี้</button></div>`;
    }
    function open() {
      const base = /^\d{4}-\d{2}-\d{2}$/.test(input.value) ? input.value : today;
      view = { y: +base.slice(0, 4), m: +base.slice(5, 7) - 1 };
      render();
      pop.hidden = false;
    }
    function choose(ymd) {
      input.value = ymd;
      label();
      pop.hidden = true;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    btn.addEventListener('click', () => { if (pop.hidden) open(); else pop.hidden = true; });
    pop.addEventListener('click', (e) => {
      const nav = e.target.closest('[data-nav]');
      const day = e.target.closest('[data-d]');
      if (nav) {
        const t = view.y * 12 + view.m + Number(nav.dataset.nav);
        view = { y: Math.floor(t / 12), m: t % 12 };
        render();
      } else if (day) choose(day.dataset.d);
      else if (e.target.closest('[data-today]')) choose(today);
    });
    document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target) && e.target !== btn) pop.hidden = true; });
    label();
    return {
      set(v) { input.value = v || ''; label(); },
      get() { return input.value; },
      disable(b) { btn.disabled = !!b; if (b) pop.hidden = true; },
    };
  }

  window.App = {
    cfg, api, session, list, summarize, validate, postRetry, ApiError, escapeHtml, matches, fmtTime, fmtClock, toast, poll,
    ev: eventStore, requireEvent, renderEventBar, datePicker, fmtDateLong, fmtDate, todayYmd, eventLabel,
  };
})();
