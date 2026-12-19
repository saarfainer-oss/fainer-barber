/* Fainer Barber Shop — income tracker (PWA)
 * Data lives on the phone only: IndexedDB (primary) + a localStorage mirror (safety copy).
 */
'use strict';
(() => {

const APP_VERSION = '1.0.0';
const DB_NAME = 'fainer-barber';
const DB_VERSION = 1;
const MIRROR_KEY = 'fainer-barber-mirror-v1';
const RELOCK_AFTER_MS = 30 * 1000;          // re-ask Face ID if the app was in the background longer than this
const BACKUP_NUDGE_DAYS = 30;

const DEFAULT_SETTINGS = {
  adultPrice: 40, soldierPrice: 20, lastCustom: 30,
  lockEnabled: false, credId: null, pinHash: null, pinSalt: null,
  lastBackup: null
};

const TYPES = {
  adult:   { label: 'תספורת מבוגר', short: 'מבוגר', dot: 'dot-adult',   mark: 'מ' },
  soldier: { label: 'תספורת חייל',  short: 'חייל',  dot: 'dot-soldier', mark: 'ח' },
  custom:  { label: 'בחירה חופשית', short: 'חופשי', dot: 'dot-custom',  mark: '₪' }
};

const state = {
  entries: [],                 // sorted ascending by ts
  settings: { ...DEFAULT_SETTINGS },
  unlocked: false,
  everUnlocked: false,
  tab: 'today',
  shownMonthTotal: null,
  openMonthKey: null,
  renderedDay: null,
  hiddenAt: 0,
  persisted: null,
  storageOk: true
};

const $ = (id) => document.getElementById(id);
const nf = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 0 });
const fmtDateLong = new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtMonth = new Intl.DateTimeFormat('he-IL', { month: 'long' });
const fmtDayHead = new Intl.DateTimeFormat('he-IL', { weekday: 'short', day: 'numeric', month: 'long' });
const fmtTime = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false });
const fmtShortDate = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric' });

const money = (n) => `<span class="num" dir="ltr"><span class="cur">₪</span>${nf.format(n)}</span>`;
const pad2 = (n) => String(n).padStart(2, '0');
const monthKeyOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`; };
const dayKeyOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const monthDate = (key) => { const [y, m] = key.split('-').map(Number); return new Date(y, m - 1, 1); };
const monthName = (key) => fmtMonth.format(monthDate(key));
const plural = (n, one, many) => (n === 1 ? one : `${nf.format(n)} ${many}`);
const haircuts = (n) => plural(n, 'תספורת אחת', 'תספורות');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12));
const sortEntries = () => state.entries.sort((a, b) => a.ts - b.ts);

/* =====================================================================
   STORAGE — IndexedDB
   ===================================================================== */
let dbPromise = null;
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) {
        const s = db.createObjectStore('entries', { keyPath: 'id' });
        s.createIndex('ts', 'ts');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      db.onclose = () => { dbPromise = null; };
      resolve(db);
    };
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

// Runs `work(tx)` in a transaction and resolves when the transaction has fully committed.
async function runTx(stores, mode, work) {
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await openDB();
      return await new Promise((resolve, reject) => {
        let tx;
        try { tx = db.transaction(stores, mode, { durability: 'strict' }); }
        catch (e) { tx = db.transaction(stores, mode); }
        const out = work(tx);
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
      });
    } catch (e) {
      lastErr = e;
      dbPromise = null; // connection may have been closed by the OS — reopen and retry once
    }
  }
  throw lastErr;
}

const idb = {
  getAll: () => runTx(['entries'], 'readonly', (tx) => {
    const out = { v: [] };
    tx.objectStore('entries').getAll().onsuccess = (e) => { out.v = e.target.result || []; };
    return out;
  }).then((o) => o.v),
  put: (entry) => runTx(['entries'], 'readwrite', (tx) => { tx.objectStore('entries').put(entry); }),
  putMany: (list) => runTx(['entries'], 'readwrite', (tx) => { const s = tx.objectStore('entries'); list.forEach((e) => s.put(e)); }),
  del: (id) => runTx(['entries'], 'readwrite', (tx) => { tx.objectStore('entries').delete(id); }),
  getKV: (key) => runTx(['kv'], 'readonly', (tx) => {
    const out = { v: undefined };
    tx.objectStore('kv').get(key).onsuccess = (e) => { out.v = e.target.result; };
    return out;
  }).then((o) => o.v),
  setKV: (key, val) => runTx(['kv'], 'readwrite', (tx) => { tx.objectStore('kv').put(val, key); })
};

/* localStorage mirror: a second copy written after every change */
function saveMirror() {
  try {
    localStorage.setItem(MIRROR_KEY, JSON.stringify({ v: 1, savedAt: Date.now(), entries: state.entries, settings: state.settings }));
  } catch (e) { /* quota or private mode — IndexedDB is still the primary store */ }
}
function readMirror() {
  try {
    const raw = localStorage.getItem(MIRROR_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && Array.isArray(obj.entries) ? obj : null;
  } catch (e) { return null; }
}

async function saveSettings() {
  saveMirror();
  try { await idb.setKV('settings', state.settings); }
  catch (e) { storageError(e); }
}

async function ensurePersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      let p = await navigator.storage.persisted();
      if (!p) p = await navigator.storage.persist();
      state.persisted = p;
    }
  } catch (e) { state.persisted = null; }
}

function storageError(e) {
  console.error(e);
  state.storageOk = false;
  showToast('⚠︎ שגיאה בשמירה — כדאי לגבות לקובץ', null, 6000);
}

/* =====================================================================
   DATA ACTIONS
   ===================================================================== */
async function addEntry(type, amount, sourceEl, ev) {
  const entry = { id: uid(), ts: Date.now(), amount, type };
  state.entries.push(entry);
  sortEntries();
  saveMirror();
  renderAll({ bump: true, newId: entry.id });
  if (sourceEl) buttonFeedback(sourceEl, amount, ev);
  showToast(`<span class="num" dir="ltr">+<span class="cur">₪</span>${nf.format(amount)}</span> נוסף`, () => removeEntry(entry.id, { silent: true }));
  try { await idb.put(entry); } catch (e) { storageError(e); }
}

async function removeEntry(id, { silent = false } = {}) {
  const idx = state.entries.findIndex((e) => e.id === id);
  if (idx < 0) return;
  const [entry] = state.entries.splice(idx, 1);
  saveMirror();
  renderAll();
  if (!silent) {
    showToast(`נמחק ${money(entry.amount)}`, () => restoreEntry(entry));
  } else {
    showToast('בוטל', null, 1600);
  }
  try { await idb.del(id); } catch (e) { storageError(e); }
}

async function restoreEntry(entry) {
  if (state.entries.some((e) => e.id === entry.id)) return;
  state.entries.push(entry);
  sortEntries();
  saveMirror();
  renderAll({ newId: entry.id });
  showToast('שוחזר', null, 1600);
  try { await idb.put(entry); } catch (e) { storageError(e); }
}

/* =====================================================================
   RENDERING
   ===================================================================== */
function renderAll(opts = {}) {
  if (!state.unlocked) return;
  renderToday(opts);
  renderMonths();
  if (state.openMonthKey) renderMonthSheet(state.openMonthKey);
}

function entryRow(e, newId) {
  const t = TYPES[e.type] || TYPES.custom;
  return `<li class="entry${e.id === newId ? ' is-new' : ''}">
    <span class="entry-dot ${t.dot}" aria-hidden="true">${t.mark}</span>
    <span class="entry-main"><span class="entry-name">${t.label}</span><span class="entry-time">${fmtTime.format(new Date(e.ts))}</span></span>
    <span class="entry-amt">${money(e.amount)}</span>
    <button class="entry-del" type="button" data-del="${esc(e.id)}" aria-label="מחיקת ${t.label}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>
    </button>
  </li>`;
}

function renderToday({ bump = false, newId = null } = {}) {
  const now = new Date();
  const mKey = monthKeyOf(now.getTime());
  const dKey = dayKeyOf(now.getTime());
  state.renderedDay = dKey;

  $('todayDate').textContent = fmtDateLong.format(now);
  $('monthLabel').textContent = `הכנסות ${monthName(mKey)}`;

  let mTotal = 0, mCount = 0;
  const today = [];
  for (const e of state.entries) {
    if (monthKeyOf(e.ts) === mKey) { mTotal += e.amount; mCount++; }
    if (dayKeyOf(e.ts) === dKey) today.push(e);
  }
  animateTotal($('monthTotal'), state.shownMonthTotal, mTotal, bump);
  state.shownMonthTotal = mTotal;
  $('monthMeta').textContent = mCount ? `${haircuts(mCount)} החודש` : 'חודש חדש — מתחילים מאפס';

  $('priceAdult').innerHTML = money(state.settings.adultPrice);
  $('priceSoldier').innerHTML = money(state.settings.soldierPrice);

  const todayTotal = today.reduce((s, e) => s + e.amount, 0);
  $('todaySum').innerHTML = today.length ? `${haircuts(today.length)} · ${money(todayTotal)}` : '';
  $('todayList').innerHTML = today.slice().reverse().map((e) => entryRow(e, newId)).join('');
  $('todayEmpty').hidden = today.length > 0;

  // gentle backup reminder
  const s = state.settings;
  const since = s.lastBackup || (state.entries[0] && state.entries[0].ts) || Date.now();
  $('backupNudge').hidden = !(state.entries.length >= 20 && Date.now() - since > BACKUP_NUDGE_DAYS * 864e5);
  $('installHint').hidden = !(isIOS() && !isStandalone());
}

function animateTotal(el, from, to, bump) {
  const set = (v) => { el.innerHTML = money(Math.round(v)); };
  if (from === null || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { set(to); return; }
  const start = performance.now(), dur = 480;
  const step = (t) => {
    const k = Math.min(1, (t - start) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    set(from + (to - from) * eased);
    if (k < 1) requestAnimationFrame(step); else set(to);
  };
  requestAnimationFrame(step);
  if (bump) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
}

function monthSummaries() {
  const map = new Map();
  for (const e of state.entries) {
    const k = monthKeyOf(e.ts);
    const m = map.get(k) || { key: k, total: 0, count: 0 };
    m.total += e.amount; m.count++;
    map.set(k, m);
  }
  const cur = monthKeyOf(Date.now());
  if (!map.has(cur)) map.set(cur, { key: cur, total: 0, count: 0 });
  return [...map.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

function renderMonths() {
  const months = monthSummaries();
  const cur = monthKeyOf(Date.now());
  const max = Math.max(1, ...months.map((m) => m.total));
  const years = new Set(months.map((m) => m.key.slice(0, 4)));
  let html = '', lastYear = null;
  for (const m of months) {
    const y = m.key.slice(0, 4);
    if (years.size > 1 && y !== lastYear) { html += `<li class="year-head">${y}</li>`; lastYear = y; }
    const isCur = m.key === cur;
    html += `<li><button class="month${isCur ? ' is-current' : ''}" type="button" data-month="${m.key}">
      <span class="month-main">
        <span class="month-name">${monthName(m.key)}${isCur ? '<span class="month-badge">החודש</span>' : ''}</span>
        <span class="month-sub">${y} · ${m.count ? haircuts(m.count) : 'אין עדיין תספורות'}</span>
        <span class="month-bar"><i style="width:${Math.round((m.total / max) * 100)}%"></i></span>
      </span>
      <span class="month-total">${money(m.total)}</span>
      <svg class="month-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>
    </button></li>`;
  }
  $('monthList').innerHTML = html;

  const total = state.entries.reduce((s, e) => s + e.amount, 0);
  const withData = months.filter((m) => m.count > 0).length;
  $('cumTotal').innerHTML = money(total);
  $('cumMeta').textContent = state.entries.length
    ? `${plural(withData, 'חודש אחד', 'חודשים')} · ${haircuts(state.entries.length)}`
    : 'עדיין אין נתונים';
}

function renderMonthSheet(key) {
  const list = state.entries.filter((e) => monthKeyOf(e.ts) === key);
  const total = list.reduce((s, e) => s + e.amount, 0);
  $('monthSheetTitle').textContent = `${monthName(key)} ${key.slice(0, 4)}`;
  $('monthSheetTotal').innerHTML = money(total);
  const counts = { adult: 0, soldier: 0, custom: 0 };
  list.forEach((e) => { counts[e.type in counts ? e.type : 'custom']++; });
  $('monthBreakdown').innerHTML = list.length
    ? Object.keys(counts).filter((k) => counts[k]).map((k) => `<span class="chip">${TYPES[k].short} × ${counts[k]}</span>`).join('')
    : '';

  const days = new Map();
  for (const e of list.slice().reverse()) {
    const k = dayKeyOf(e.ts);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(e);
  }
  let html = '';
  for (const [, items] of days) {
    const sum = items.reduce((s, e) => s + e.amount, 0);
    html += `<div class="day-group"><div class="day-head"><span>${fmtDayHead.format(new Date(items[0].ts))}</span><b>${money(sum)}</b></div>
      <ul class="entry-list">${items.map((e) => entryRow(e)).join('')}</ul></div>`;
  }
  $('monthDays').innerHTML = html || '<p class="empty">אין תספורות בחודש הזה</p>';
}

/* =====================================================================
   UI: feedback, toast, dialogs, sheets, tabs
   ===================================================================== */
function buttonFeedback(btn, amount, ev) {
  const r = btn.getBoundingClientRect();
  const size = Math.max(r.width, r.height) * 2.2;
  const x = (ev && ev.clientX ? ev.clientX : r.left + r.width / 2) - r.left - size / 2;
  const y = (ev && ev.clientY ? ev.clientY : r.top + r.height / 2) - r.top - size / 2;
  const rip = document.createElement('span');
  rip.className = 'ripple';
  rip.style.cssText = `width:${size}px;height:${size}px;left:${x}px;top:${y}px`;
  btn.appendChild(rip);
  setTimeout(() => rip.remove(), 600);
  if (!btn.classList.contains('act-custom')) {
    const f = document.createElement('span');
    f.className = 'float-plus';
    f.innerHTML = `<span class="num" dir="ltr">+${nf.format(amount)}</span>`;
    btn.appendChild(f);
    setTimeout(() => f.remove(), 850);
  }
  if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
}

let toastTimer = null, toastUndoFn = null;
function showToast(html, undoFn, ms = 5000) {
  const t = $('toast');
  $('toastText').innerHTML = html;
  toastUndoFn = undoFn || null;
  $('toastUndo').hidden = !undoFn;
  t.hidden = false;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
function hideToast() {
  const t = $('toast');
  t.classList.remove('show');
  toastUndoFn = null;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (!t.classList.contains('show')) t.hidden = true; }, 300);
}

function dialog(title, text, okLabel = 'אישור', { danger = false, cancelLabel = 'ביטול', noCancel = false } = {}) {
  return new Promise((resolve) => {
    $('dialogTitle').textContent = title;
    $('dialogText').textContent = text;
    const ok = $('dialogOk'), cancel = $('dialogCancel');
    ok.textContent = okLabel;
    ok.classList.toggle('danger', danger);
    cancel.textContent = cancelLabel;
    cancel.hidden = noCancel;
    ok.parentElement.style.gridTemplateColumns = noCancel ? '1fr' : '';
    $('dialog').hidden = false;
    const done = (v) => { $('dialog').hidden = true; ok.onclick = cancel.onclick = null; resolve(v); };
    ok.onclick = () => done(true);
    cancel.onclick = () => done(false);
  });
}

const sheetStack = [];
function openSheet(id) {
  const sh = $(id);
  if (id !== 'sheetPin') hideToast();
  if (sheetStack.includes(id)) return;
  sheetStack.push(id);
  const bd = $('backdrop');
  bd.hidden = false;
  sh.hidden = false;
  void sh.offsetHeight;
  bd.classList.add('show');
  sh.classList.add('show');
}
function closeSheet(id = sheetStack[sheetStack.length - 1]) {
  if (!id) return;
  const i = sheetStack.indexOf(id);
  if (i < 0) return;
  sheetStack.splice(i, 1);
  const sh = $(id);
  sh.classList.remove('show');
  setTimeout(() => { if (!sh.classList.contains('show')) sh.hidden = true; }, 340);
  if (id === 'sheetMonth') state.openMonthKey = null;
  if (!sheetStack.length) {
    const bd = $('backdrop');
    bd.classList.remove('show');
    setTimeout(() => { if (!sheetStack.length) bd.hidden = true; }, 260);
  }
}
function closeAllSheets() { [...sheetStack].reverse().forEach((id) => closeSheet(id)); if (pinState) finishPin(null); }

function setTab(tab) {
  state.tab = tab;
  $('app').classList.toggle('on-months', tab === 'months');
  $('screen-today').classList.toggle('is-off', tab !== 'today');
  $('screen-months').classList.toggle('is-off', tab !== 'months');
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
}

/* =====================================================================
   CUSTOM AMOUNT SLIDER (snaps to steps of 5, ₪0–₪100)
   ===================================================================== */
const slider = { value: 30, dragging: false, typed: false };
function setSliderValue(v, fromUser) {
  v = Math.max(0, Math.min(100, Math.round(v / 5) * 5));
  const changed = v !== slider.value;
  slider.value = v;
  const el = $('slider');
  el.style.setProperty('--p', v / 100);
  el.setAttribute('aria-valuenow', v);
  el.setAttribute('aria-valuetext', `₪${v}`);
  $('customValue').innerHTML = money(v);
  $('sliderTicks').querySelectorAll('i').forEach((t, i) => t.classList.toggle('on', i * 5 <= v));
  const btn = $('customConfirm');
  btn.disabled = v === 0;
  btn.innerHTML = v ? `הוספת ${money(v)}` : 'בחר סכום';
  if (changed && fromUser) {
    const cv = $('customValue');
    cv.classList.remove('tick'); void cv.offsetWidth; cv.classList.add('tick');
    if (navigator.vibrate) { try { navigator.vibrate(4); } catch (e) {} }
  }
}
function sliderValueFromX(clientX) {
  const r = $('slider').getBoundingClientRect();
  const left = r.left + 18, width = r.width - 36;
  const frac = (left + width - clientX) / width;            // RTL: ₪0 on the right, ₪100 on the left
  return Math.max(0, Math.min(1, frac)) * 100;
}
function initSlider() {
  const el = $('slider');
  $('sliderTicks').innerHTML = Array.from({ length: 21 }, (_, i) =>
    `<i class="${i % 2 === 0 ? 'major' : ''}" style="inset-inline-start:${i * 5}%"></i>`).join('');

  if (!window.PointerEvent) {           // very old browsers only: fall back to typing a number
    slider.typed = true;
    $('sliderWrap').hidden = true;
    document.querySelector('.slider-scale').hidden = true;
    $('typedFallback').hidden = false;
    $('typedInput').addEventListener('input', () => {
      const v = parseInt($('typedInput').value, 10);
      $('customValue').innerHTML = money(Number.isFinite(v) ? v : 0);
      $('customConfirm').disabled = !(v > 0);
    });
    return;
  }
  el.addEventListener('pointerdown', (e) => {
    slider.dragging = true;
    el.classList.add('dragging');
    try { el.setPointerCapture(e.pointerId); } catch (err) {}
    setSliderValue(sliderValueFromX(e.clientX), true);
    e.preventDefault();
  });
  el.addEventListener('pointermove', (e) => { if (slider.dragging) setSliderValue(sliderValueFromX(e.clientX), true); });
  const end = () => { slider.dragging = false; el.classList.remove('dragging'); };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('keydown', (e) => {
    const map = { ArrowLeft: 5, ArrowUp: 5, ArrowRight: -5, ArrowDown: -5, Home: -100, End: 100 };
    if (e.key in map) { setSliderValue(slider.value + map[e.key], true); e.preventDefault(); }
  });
  $('stepUp').addEventListener('click', () => setSliderValue(slider.value + 5, true));
  $('stepDown').addEventListener('click', () => setSliderValue(slider.value - 5, true));
}
function openCustom() {
  if (slider.typed) { $('typedInput').value = ''; $('customValue').innerHTML = money(0); $('customConfirm').disabled = true; $('customConfirm').textContent = 'הוספה'; }
  else setSliderValue(state.settings.lastCustom || 30, false);
  openSheet('sheetCustom');
}
function confirmCustom(ev) {
  let v = slider.value;
  if (slider.typed) v = Math.max(0, Math.min(10000, parseInt($('typedInput').value, 10) || 0));
  if (!(v > 0)) return;
  closeSheet('sheetCustom');
  addEntry('custom', v, $('btnCustom'), null);
  if (!slider.typed && state.settings.lastCustom !== v) { state.settings.lastCustom = v; saveSettings(); }
}

/* =====================================================================
   SETTINGS
   ===================================================================== */
function openSettings() {
  document.querySelectorAll('.stepper').forEach((st) => { st.querySelector('input').value = state.settings[st.dataset.price]; });
  $('lockToggle').checked = !!state.settings.lockEnabled;
  updateLockStatus();
  updateBackupInfo();
  updateStorageInfo();
  openSheet('sheetSettings');
}
function setPrice(key, value) {
  const v = Math.max(0, Math.min(1000, Math.round(Number(value))));
  if (!Number.isFinite(v)) return;
  state.settings[key] = v;
  document.querySelector(`.stepper[data-price="${key}"] input`).value = v;
  saveSettings();
  renderToday();
}
function updateLockStatus() {
  const s = state.settings;
  $('lockStatus').textContent = s.lockEnabled
    ? (s.credId ? 'פעיל · Face ID בכל פתיחה, עם קוד גיבוי' : 'פעיל · נעילה עם קוד בן 4 ספרות')
    : 'האפליקציה תבקש Face ID בכל פתיחה';
}
function updateBackupInfo() {
  const lb = state.settings.lastBackup;
  let txt;
  if (!lb) txt = 'עדיין לא בוצע גיבוי.';
  else {
    const days = Math.floor((Date.now() - lb) / 864e5);
    txt = `גיבוי אחרון: ${days === 0 ? 'היום' : days === 1 ? 'אתמול' : `לפני ${days} ימים`} (${fmtShortDate.format(new Date(lb))}).`;
  }
  $('backupInfo').textContent = `${txt} הקובץ כולל את כל ההיסטוריה ואפשר לשחזר ממנו בכל אייפון.`;
}
async function updateStorageInfo() {
  const parts = [`${nf.format(state.entries.length)} רשומות שמורות`];
  if (state.persisted === true) parts.push('אחסון קבוע: מאושר ✓');
  else if (state.persisted === false) parts.push('אחסון קבוע: לא אושר עדיין');
  if (!isStandalone()) parts.push('פתוח בדפדפן — הנתונים כאן נפרדים מהאפליקציה במסך הבית');
  if (!state.storageOk) parts.push('⚠︎ הייתה שגיאת שמירה — מומלץ לגבות');
  $('storageInfo').textContent = parts.join(' · ');
  $('appVersion').textContent = APP_VERSION;
}

/* ---------- Backup / Restore ---------- */
function buildBackup() {
  return {
    app: 'fainer-barber',
    format: 1,
    exportedAt: new Date().toISOString(),
    count: state.entries.length,
    total: state.entries.reduce((s, e) => s + e.amount, 0),
    settings: { adultPrice: state.settings.adultPrice, soldierPrice: state.settings.soldierPrice },
    entries: state.entries.map(({ id, ts, amount, type }) => ({ id, ts, amount, type, date: new Date(ts).toISOString() }))
  };
}
async function doBackup() {
  if (!state.entries.length) { await dialog('אין מה לגבות', 'עדיין לא נרשמו תספורות.', 'הבנתי', { noCancel: true }); return; }
  const d = new Date();
  const name = `fainer-barber-backup-${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}.json`;
  const json = JSON.stringify(buildBackup(), null, 1);
  const file = new File([json], name, { type: 'application/json' });
  let shared = false;
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'גיבוי Fainer Barber' });
      shared = true;
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;      // user closed the share sheet
  }
  if (!shared) {
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 20000);
  }
  state.settings.lastBackup = Date.now();
  await saveSettings();
  updateBackupInfo();
  renderToday();
  showToast('הגיבוי נוצר — שמור אותו ב„קבצים״ או ב-iCloud', null, 4000);
}

function parseBackup(obj) {
  if (!obj || obj.app !== 'fainer-barber' || !Array.isArray(obj.entries)) return null;
  const entries = [];
  for (const e of obj.entries) {
    if (!e || typeof e.id !== 'string' || e.id.length > 100) continue;
    const ts = Number(e.ts), amount = Number(e.amount);
    if (!Number.isFinite(ts) || ts <= 0 || !Number.isFinite(amount) || amount < 0 || amount > 100000) continue;
    entries.push({ id: e.id, ts, amount: Math.round(amount), type: TYPES[e.type] ? e.type : 'custom' });
  }
  const st = obj.settings || {};
  const price = (v) => (Number.isFinite(Number(v)) && v >= 0 && v <= 1000 ? Math.round(Number(v)) : null);
  return { entries, adultPrice: price(st.adultPrice), soldierPrice: price(st.soldierPrice) };
}
async function doRestore(file) {
  let data;
  try { data = parseBackup(JSON.parse(await file.text())); } catch (e) { data = null; }
  if (!data) { await dialog('הקובץ לא תקין', 'זה לא נראה כמו קובץ גיבוי של Fainer Barber.', 'הבנתי', { noCancel: true }); return; }
  const existing = new Set(state.entries.map((e) => e.id));
  const fresh = data.entries.filter((e) => !existing.has(e.id));
  const sorted = data.entries.slice().sort((a, b) => a.ts - b.ts);
  const range = sorted.length ? `${fmtShortDate.format(new Date(sorted[0].ts))} – ${fmtShortDate.format(new Date(sorted[sorted.length - 1].ts))}` : '';
  const ok = await dialog('שחזור מגיבוי',
    `בקובץ ${haircuts(data.entries.length)}${range ? ` (${range})` : ''}.\n` +
    `${fresh.length ? `${haircuts(fresh.length)} יתווספו` : 'כל התספורות כבר קיימות כאן'}.\nשום דבר קיים לא יימחק.`,
    'שחזור');
  if (!ok) return;
  const wasEmpty = state.entries.length === 0;
  try { if (fresh.length) await idb.putMany(fresh); }
  catch (e) { storageError(e); return; }
  state.entries.push(...fresh);
  sortEntries();
  if (wasEmpty) {   // fresh phone: take the prices from the backup too
    if (data.adultPrice !== null) state.settings.adultPrice = data.adultPrice;
    if (data.soldierPrice !== null) state.settings.soldierPrice = data.soldierPrice;
  }
  await saveSettings();
  renderAll();
  openSettings();
  showToast(fresh.length ? `שוחזרו ${haircuts(fresh.length)}` : 'הכל כבר היה שמור', null, 3500);
}

/* =====================================================================
   LOCK: Face ID via WebAuthn (platform authenticator) + 4-digit backup code
   ===================================================================== */
const b64u = {
  enc: (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => { const p = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(p + '='.repeat((4 - (p.length % 4)) % 4)), (c) => c.charCodeAt(0)); }
};
const randBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(str) { return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))); }

async function platformAuthAvailable() {
  try {
    return !!(window.isSecureContext && window.PublicKeyCredential &&
      PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) { return false; }
}

async function registerFaceId() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: randBytes(32),
      rp: { name: 'Fainer Barber' },
      user: { id: randBytes(16), name: 'Fainer Barber', displayName: 'Fainer Barber' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred', requireResidentKey: false },
      timeout: 60000,
      attestation: 'none'
    }
  });
  if (!cred) throw new Error('No credential');
  return b64u.enc(cred.rawId);
}

let faceIdPending = null;
function verifyFaceId() {
  if (faceIdPending) return faceIdPending;
  faceIdPending = (async () => {
    const credId = state.settings.credId;
    if (!credId) throw new Error('no-credential');
    const a = await navigator.credentials.get({
      publicKey: {
        challenge: randBytes(32),
        allowCredentials: [{ type: 'public-key', id: b64u.dec(credId), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60000
      }
    });
    if (!a || b64u.enc(a.rawId) !== credId) throw new Error('credential-mismatch');
    const flags = new Uint8Array(a.response.authenticatorData)[32];
    if (!(flags & 0x01) || !(flags & 0x04)) throw new Error('user-not-verified'); // UP + UV flags
    return true;
  })();
  faceIdPending.then(() => { faceIdPending = null; }, () => { faceIdPending = null; });
  return faceIdPending;
}

/* ---- PIN pad ---- */
let pinState = null; // { buf, resolve }
function pinPrompt(title, sub) {
  return new Promise((resolve) => {
    if (pinState) pinState.resolve(null);
    pinState = { buf: '', resolve };
    $('pinTitle').textContent = title;
    $('pinSub').textContent = sub || '';
    drawPinDots();
    openSheet('sheetPin');
  });
}
function drawPinDots() {
  const n = pinState ? pinState.buf.length : 0;
  $('pinDots').querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i < n));
}
function finishPin(value) {
  if (!pinState) return;
  const r = pinState.resolve;
  pinState = null;
  r(value);
}
function pinKey(k) {
  if (!pinState) return;
  if (k === 'cancel') { closeSheet('sheetPin'); finishPin(null); return; }
  if (k === 'del') { pinState.buf = pinState.buf.slice(0, -1); drawPinDots(); return; }
  if (pinState.buf.length >= 4) return;
  pinState.buf += k;
  drawPinDots();
  if (pinState.buf.length === 4) { const v = pinState.buf; setTimeout(() => finishPin(v), 140); }
}
function pinError(msg) {
  const dots = $('pinDots');
  dots.classList.remove('shake'); void dots.offsetWidth; dots.classList.add('shake');
  $('pinSub').textContent = msg;
}

async function setupPin() {
  let sub = 'קוד גיבוי למקרה ש-Face ID לא עובד';
  for (;;) {
    const a = await pinPrompt('בחירת קוד גיבוי', sub);
    if (a === null) return null;
    const b = await pinPrompt('הקלד שוב את הקוד', 'לאימות');
    if (b === null) return null;
    if (a === b) { closeSheet('sheetPin'); return a; }
    sub = 'הקודים לא תאמו — נסה שוב';
    pinError(sub);
    await new Promise((r) => setTimeout(r, 450));
  }
}

let pinFails = 0, pinBlockedUntil = 0;
async function verifyPinFlow() {
  const s = state.settings;
  if (!s.pinHash) return false;
  let sub = 'הזן את קוד הגיבוי';
  for (;;) {
    if (Date.now() < pinBlockedUntil) sub = `יותר מדי ניסיונות. נסה שוב בעוד ${Math.ceil((pinBlockedUntil - Date.now()) / 1000)} שניות`;
    const p = await pinPrompt('כניסה עם קוד', sub);
    if (p === null) return false;
    if (Date.now() < pinBlockedUntil) { pinError('המתן ונסה שוב'); continue; }
    if (await sha256Hex(s.pinSalt + p) === s.pinHash) { pinFails = 0; closeSheet('sheetPin'); return true; }
    pinFails++;
    if (pinFails >= 5) { pinBlockedUntil = Date.now() + 30000; pinFails = 0; }
    sub = 'קוד שגוי';
    pinError(sub);
    await new Promise((r) => setTimeout(r, 400));
  }
}

async function verifyOwner() {
  if (state.settings.credId) {
    try { await verifyFaceId(); return true; } catch (e) { /* fall back to code */ }
  }
  return verifyPinFlow();
}

async function enableLock() {
  let credId = null;
  if (await platformAuthAvailable()) {
    try { credId = await registerFaceId(); }
    catch (e) {
      if (e && e.name === 'NotAllowedError') { showToast('Face ID בוטל — הנעילה לא הופעלה', null, 3000); return; }
      const go = await dialog('לא ניתן להפעיל Face ID', 'אפשר במקום זה לנעול את האפליקציה עם קוד בן 4 ספרות.', 'נעילה עם קוד');
      if (!go) return;
    }
  } else {
    const go = await dialog('Face ID לא זמין כאן',
      'Face ID עובד כשהאפליקציה מותקנת ממסך הבית מכתובת מאובטחת (https). בינתיים אפשר לנעול עם קוד בן 4 ספרות.',
      'נעילה עם קוד');
    if (!go) return;
  }
  const pin = await setupPin();
  if (!pin) { showToast('הנעילה לא הופעלה', null, 2500); return; }
  const salt = toHex(randBytes(16));
  Object.assign(state.settings, { lockEnabled: true, credId, pinSalt: salt, pinHash: await sha256Hex(salt + pin) });
  await saveSettings();
  showToast(credId ? 'נעילת Face ID הופעלה' : 'נעילה עם קוד הופעלה', null, 2500);
}
async function disableLock() {
  if (!(await verifyOwner())) return;
  Object.assign(state.settings, { lockEnabled: false, credId: null, pinSalt: null, pinHash: null });
  await saveSettings();
  showToast('הנעילה בוטלה', null, 2500);
}

function showLock(autoPrompt) {
  state.unlocked = false;
  closeAllSheets();
  hideToast();
  const hasFace = !!state.settings.credId;
  $('lockFaceBtn').hidden = !hasFace;
  $('lockPinBtn').textContent = hasFace ? 'כניסה עם קוד גיבוי' : 'כניסה עם קוד';
  $('lockPinBtn').classList.toggle('btn-lock', !hasFace);
  $('lockPinBtn').classList.toggle('link-lock', hasFace);
  $('lockMsg').textContent = 'האפליקציה נעולה';
  $('lock').hidden = false;
  $('privacyCover').hidden = true;
  if (!state.everUnlocked) $('app').hidden = true;
  if (autoPrompt) setTimeout(() => (hasFace ? tryFaceUnlock() : tryPinUnlock()), 300);
}
async function tryFaceUnlock() {
  if (state.unlocked) return;
  $('lockMsg').textContent = 'מאמת…';
  try { await verifyFaceId(); unlock(); }
  catch (e) {
    $('lockMsg').textContent = (e && e.name === 'NotAllowedError')
      ? 'הקש על הכפתור כדי לנסות שוב, או היכנס עם הקוד'
      : 'Face ID לא הצליח — אפשר להיכנס עם הקוד';
  }
}
async function tryPinUnlock() {
  if (state.unlocked) return;
  if (await verifyPinFlow()) unlock();
}
function unlock() {
  state.unlocked = true;
  state.everUnlocked = true;
  $('lock').hidden = true;
  $('app').hidden = false;
  $('privacyCover').hidden = true;
  renderAll();
}

/* =====================================================================
   ENVIRONMENT HELPERS
   ===================================================================== */
function isStandalone() {
  return window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
}
function isIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/* =====================================================================
   WIRING
   ===================================================================== */
function wireUI() {
  $('btnAdult').addEventListener('click', (e) => addEntry('adult', state.settings.adultPrice, e.currentTarget, e));
  $('btnSoldier').addEventListener('click', (e) => addEntry('soldier', state.settings.soldierPrice, e.currentTarget, e));
  $('btnCustom').addEventListener('click', openCustom);
  $('customConfirm').addEventListener('click', confirmCustom);
  initSlider();

  document.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { removeEntry(del.dataset.del); return; }
    const m = e.target.closest('[data-month]');
    if (m) { state.openMonthKey = m.dataset.month; renderMonthSheet(m.dataset.month); openSheet('sheetMonth'); return; }
    if (e.target.closest('[data-open-settings]')) { openSettings(); return; }
    if (e.target.closest('[data-close-sheet]')) { closeSheet(e.target.closest('.sheet').id); return; }
    const tab = e.target.closest('[data-tab]');
    if (tab) setTab(tab.dataset.tab);
  });
  $('backdrop').addEventListener('click', () => {
    const top = sheetStack[sheetStack.length - 1];
    if (top === 'sheetPin') { closeSheet('sheetPin'); finishPin(null); } else closeSheet(top);
  });

  $('toastUndo').addEventListener('click', () => { const fn = toastUndoFn; hideToast(); if (fn) fn(); });

  $('pinPad').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) pinKey(b.dataset.k); });

  document.querySelectorAll('.stepper').forEach((st) => {
    const key = st.dataset.price, input = st.querySelector('input');
    st.querySelectorAll('[data-delta]').forEach((b) => b.addEventListener('click', () => setPrice(key, (state.settings[key] || 0) + Number(b.dataset.delta))));
    input.addEventListener('change', () => {
      const v = parseInt(input.value, 10);
      if (Number.isFinite(v)) setPrice(key, v); else input.value = state.settings[key];
    });
  });

  $('lockToggle').addEventListener('change', async () => {
    const toggle = $('lockToggle');
    const want = toggle.checked;
    toggle.checked = !!state.settings.lockEnabled;
    toggle.disabled = true;
    try { if (want) await enableLock(); else await disableLock(); }
    finally {
      toggle.disabled = false;
      toggle.checked = !!state.settings.lockEnabled;
      updateLockStatus();
    }
  });

  $('lockFaceBtn').addEventListener('click', tryFaceUnlock);
  $('lockPinBtn').addEventListener('click', tryPinUnlock);

  $('backupBtn').addEventListener('click', doBackup);
  $('nudgeBackupBtn').addEventListener('click', doBackup);
  $('restoreBtn').addEventListener('click', () => { $('restoreInput').value = ''; $('restoreInput').click(); });
  $('restoreInput').addEventListener('change', () => { const f = $('restoreInput').files[0]; if (f) doRestore(f); });

  // swipe between the two screens
  let sx = 0, sy = 0, st = 0, tracking = false;
  const screens = $('screens');
  screens.addEventListener('touchstart', (e) => {
    if (sheetStack.length || e.touches.length !== 1) { tracking = false; return; }
    tracking = true; sx = e.touches[0].clientX; sy = e.touches[0].clientY; st = Date.now();
  }, { passive: true });
  screens.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    if (Math.abs(dx) > 70 && Math.abs(dy) < 50 && Date.now() - st < 600) {
      // RTL: "months" lies to the left, so swiping the content to the right reveals it
      setTab(dx > 0 ? 'months' : 'today');
    }
  }, { passive: true });

  // privacy + re-lock when coming back from the background
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      state.hiddenAt = Date.now();
      if (state.settings.lockEnabled && state.unlocked) $('privacyCover').hidden = false;
    } else {
      if (state.settings.lockEnabled && state.unlocked && Date.now() - state.hiddenAt > RELOCK_AFTER_MS) showLock(true);
      $('privacyCover').hidden = true;
      if (state.unlocked && state.renderedDay !== dayKeyOf(Date.now())) renderAll();
    }
  });
  // new day / new month while the app stays open
  setInterval(() => { if (state.unlocked && !document.hidden && state.renderedDay !== dayKeyOf(Date.now())) renderAll(); }, 30000);
}

/* =====================================================================
   BOOT
   ===================================================================== */
async function boot() {
  let idbOk = true, storedSettings;
  try {
    const [entries, settings] = await Promise.all([idb.getAll(), idb.getKV('settings')]);
    state.entries = entries;
    storedSettings = settings;
    state.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  } catch (e) {
    idbOk = false;
    console.error('IndexedDB failed', e);
  }

  // Recover from the localStorage mirror if IndexedDB came back empty or failed
  const mirror = readMirror();
  if (mirror) {
    if (!idbOk) {
      state.entries = mirror.entries;
      state.settings = { ...DEFAULT_SETTINGS, ...(mirror.settings || {}) };
      state.storageOk = false;
    } else if (state.entries.length === 0 && mirror.entries.length) {
      state.entries = mirror.entries.slice();
      try { await idb.putMany(state.entries); } catch (e) { state.storageOk = false; }
      if (!storedSettings && mirror.settings) {
        state.settings = { ...DEFAULT_SETTINGS, ...mirror.settings };
        try { await idb.setKV('settings', state.settings); } catch (e) {}
      }
    }
  }
  sortEntries();
  saveMirror();
  ensurePersistentStorage();
  wireUI();

  document.body.classList.remove('booting');
  if (state.settings.lockEnabled) showLock(true);
  else unlock();

  if (!idbOk) showToast('⚠︎ האחסון במכשיר לא זמין — מומלץ לגבות לקובץ', null, 6000);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW registration failed', e));
  }
}

boot();
})();
