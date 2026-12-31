import { getSchedule } from "./schedule-repository.js?v=2";
/* ══════════════════════════════════════════════════════════════════
   js/attendance.js — نظام الحضور والغياب (ملف مستقل بالكامل)
   ══════════════════════════════════════════════════════════════════
   موديل البيانات (Supabase عبر AttendanceSQL — بلا أي قراءة أو كتابة Firestore):
   - إعدادات النظام وجدول الأسبوع لكل عالم: settings { enabled, useStudySchedule }
       و schedules { day: { enabled, startTime, endTime, subjects:[{id,name,order}] } }
   - سجل كل طالب (صف لكل يوم، يقرأه ويكتبه صاحبه فقط):
       { status:"present"|"partial"|"absent",
         totalSubjects, presentSubjects, absentSubjects,
         subjects:[{name,status}], completedAt }

   قواعد أساسية (حسب التصميم المطلوب):
   - عدم الاختيار = يفضل الحالة "pending" (مفيش مستند اتكتب) —
     ومش بيتحسب غياب أبدًا إلا لو المستخدم دوس "لا" بنفسه.
   - أول ما يسجّل حالة اليوم (أي حالة) مش بيتسأل تاني في نفس اليوم.
   - الجدول (Schedule) منفصل عن السجل (Record): تعديل المالك لجدول
     يوم معين مايأثرش على سجلات قديمة اتسجلت قبل كده.
   - الوقت بيتحسب بتوقيت القاهرة دايمًا (مش وقت جهاز المستخدم).
══════════════════════════════════════════════════════════════════ */

function _db() { return window.db; }
function _sql() { const s = window.AttendanceSQL; if (!s || !s.enabled()) throw new Error("attendance-sql-unavailable"); return s; }
function _cfgSnap(cfg) { return { exists: () => !!cfg.settings, data: () => cfg.settings || {} }; }

// ── World Isolation: activeWorldContext() هو المصدر الوحيد للعالم ──
function _worldId() {
  return (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
}

const _escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const DAY_LABELS = {
  sunday: "الأحد", monday: "الإثنين", tuesday: "الثلاثاء",
  wednesday: "الأربعاء", thursday: "الخميس", friday: "الجمعة", saturday: "السبت"
};
const DAY_ORDER = ["sunday","monday","tuesday","wednesday","thursday","friday","saturday"];

// ── وقت القاهرة الحالي (بغض النظر عن توقيت جهاز المستخدم) ──
function _cairoNow() {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false, weekday: "long"
  });
  const parts = {};
  fmt.formatToParts(new Date()).forEach(p => { parts[p.type] = p.value; });
  return {
    dateStr: `${parts.year}-${parts.month}-${parts.day}`,
    hhmm: `${parts.hour}:${parts.minute}`,
    weekday: (parts.weekday || "").toLowerCase()
  };
}

// ── ربط الجدول الدراسي (attendanceSettings.useStudySchedule === true) ──
// ▸ ربط حي وليس نسخًا: الحصص تُقرأ من studySchedule وقت الفحص، ولا يُكتب منها شيء في attendanceSchedules.
// ▸ نفس شكل مستند جدول اليوم الذي تتوقعه checkAttendancePopup: وقت ظهور واحد لليوم (= أبكر بداية حصة مفعّلة)
//   ونهاية 23:59 (نفس قيمة الحفظ اليدوي الحالي) ومواد مرتبة بوقتها (subject ثم subject2 لو موجودة، بلا تكرار).
const _WEEKDAY_TO_SS_KEY = { sunday: "sun", monday: "mon", tuesday: "tue", wednesday: "wed", thursday: "thu", friday: "fri", saturday: "sat" };

function _buildStudyDay(lectures) {
  const items = [];
  lectures.forEach(l => {
    if (l.enabled === false) return; // الحصص المتوقفة لا تدخل الحضور
    if ((l.subject || "").trim() && l.startTime) items.push({ name: l.subject.trim(), time: l.startTime });
    if ((l.subject2 || "").trim() && l.startTime2) items.push({ name: l.subject2.trim(), time: l.startTime2 });
  });
  if (!items.length) return null;
  items.sort((a, b) => a.time.localeCompare(b.time));
  const seen = new Set();
  const subjects = [];
  items.forEach(it => {
    if (seen.has(it.name)) return;
    seen.add(it.name);
    subjects.push({ id: `subject_${subjects.length + 1}`, name: it.name, order: subjects.length + 1 });
  });
  return { enabled: true, startTime: items[0].time, endTime: "23:59", subjects };
}

// جداول الأسبوع كله دفعة واحدة: { sunday: sched|null, ... } — استعلام واحد للجدول الدراسي أو 7 مستندات يدوية
async function _loadScheds(wid, linked, manual) {
  const out = {};
  if (linked) {
    const snap = await getSchedule(_db(), wid);
    const byDay = {};
    snap.forEach(d => { const l = d.data(); if (l.worldId === wid) (byDay[l.day] = byDay[l.day] || []).push(l); }); // عزل العالم
    DAY_ORDER.forEach(wd => { out[wd] = _buildStudyDay(byDay[_WEEKDAY_TO_SS_KEY[wd]] || []); });
  } else {
    DAY_ORDER.forEach(wd => { out[wd] = (manual && manual[wd]) || null; });
  }
  return out;
}

function _dateParts(dateStr) { return dateStr.split("-").map(Number); }
function _cairoDateMinus(dateStr, n) {
  const [y, m, d] = _dateParts(dateStr);
  const t = new Date(Date.UTC(y, m - 1, d - n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}
function _weekdayOf(dateStr) {
  const [y, m, d] = _dateParts(dateStr);
  return DAY_ORDER[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
function _cairoDateOf(date) {
  const parts = {};
  new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(date).forEach(p => { parts[p.type] = p.value; });
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/* ══════════════════════════════════════════
   جانب المستخدم — نافذة تسجيل الحضور اليومية
══════════════════════════════════════════ */
let _pendingDate = null;
let _pendingSubjects = [];

// ── طابور الأسئلة: أيام فاتت بلا سجل (الأقدم أولًا، حتى LOOKBACK_DAYS) ثم اليوم الحالي في معاد ظهوره ──
const LOOKBACK_DAYS = 14;
let _queue = [];          // [{ date, at, subjects }]
let _queueUid = null;     // صاحب الطابور الحالي (تبديل الحساب بدون Reload يصفّره)
let _todayTimer = null;   // setTimeout واحد فقط لمعاد اليوم الحالي — بلا Polling
let _checkedDate = null;  // تاريخ القاهرة وقت آخر فحص
let _checking = false;

function _isPopupShown() { return !!_el("attPopupBackdrop")?.classList.contains("show"); }

export async function checkAttendancePopup() {
  if (_checking) return;
  _checking = true;
  try {
    const uid = window.currentUser?.uid;
    if (!uid) return;
    if (_queueUid !== uid) {
      _queue = []; _queueUid = uid;
      if (_todayTimer) { clearTimeout(_todayTimer); _todayTimer = null; }
    }
    if (_isPopupShown()) return;

    const wid = _worldId();
    if (!wid) return; // ✅ World Isolation: بلا عالم صالح لا تُعرض أي بيانات حضور

    const cfg = await _sql().getConfig();
    const cfgSnap = _cfgSnap(cfg);
    if (!cfgSnap.exists() || cfgSnap.data().enabled !== true) { _queue = []; return; }

    const { dateStr, hhmm } = _cairoNow();
    _checkedDate = dateStr;
    let from = _cairoDateMinus(dateStr, LOOKBACK_DAYS);
    const created = window._currentUserData?.createdAt?.toDate?.();
    if (created) { const cd = _cairoDateOf(created); if (cd > from) from = cd; } // لا نسأل عن أيام قبل إنشاء الحساب

    const scheds = await _loadScheds(wid, cfgSnap.data().useStudySchedule === true, cfg.schedules);
    const done = new Set(Object.keys(await _sql().listRecords(from, null)));

    const queue = [];
    for (let i = LOOKBACK_DAYS; i >= 0; i--) {
      const ds = _cairoDateMinus(dateStr, i);
      if (ds < from || done.has(ds)) continue;
      const sc = scheds[_weekdayOf(ds)];
      if (!sc || !sc.enabled || !Array.isArray(sc.subjects) || !sc.subjects.length) continue;
      const isToday = ds === dateStr;
      if (isToday && sc.endTime && hhmm > sc.endTime) continue;
      queue.push({
        date: ds,
        at: isToday ? (sc.startTime || "00:00") : "00:00",
        subjects: sc.subjects.slice().sort((a, b) => (a.order || 0) - (b.order || 0))
      });
    }
    _queue = queue;
    _showNext();
  } catch (e) { console.error(e); }
  finally { _checking = false; }
}

function _showNext() {
  if (_todayTimer) { clearTimeout(_todayTimer); _todayTimer = null; }
  if (!_queue.length || window.currentUser?.uid !== _queueUid || _isPopupShown()) return;
  const it = _queue[0];
  const { dateStr, hhmm } = _cairoNow();
  if (it.date === dateStr && hhmm < it.at) {
    const [h, m] = it.at.split(":").map(Number);
    const [ch, cm] = hhmm.split(":").map(Number);
    _todayTimer = setTimeout(_showNext, Math.max(1000, ((h * 60 + m) - (ch * 60 + cm)) * 60000));
    return;
  }
  _pendingDate = it.date;
  _pendingSubjects = it.subjects;
  _showMainStep();
}

function _afterSave(savedDate) {
  if (_queue[0] && _queue[0].date === savedDate) _queue.shift();
  setTimeout(_showNext, 350);
}

// بدون Polling: إعادة فحص فقط عند رجوع التبويب لو اتغيّر اليوم، أو إكمال الطابور لو معاده جه
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !_queueUid) return;
  if (_cairoNow().dateStr !== _checkedDate) { checkAttendancePopup(); return; }
  if (_queue.length) _showNext();
});

function _el(id) { return document.getElementById(id); }

function _showMainStep() {
  const bd = _el("attPopupBackdrop");
  if (!bd) return;
  const isToday = _pendingDate === _cairoNow().dateStr;
  const dayLabel = DAY_LABELS[_weekdayOf(_pendingDate)] || "";
  const titleEl = _el("attPopupStepMain").querySelector(".att-popup-title");
  const subEl = _el("attPopupStepMain").querySelector(".att-popup-sub");
  if (titleEl) titleEl.textContent = isToday ? "حضور اليوم" : `حضور يوم ${dayLabel} ${_pendingDate}`;
  if (subEl) subEl.textContent = isToday ? "هل حضرت الجامعة اليوم؟" : `هل حضرت الجامعة يوم ${dayLabel}؟`;
  _el("attPopupStepMain").style.display = "";
  _el("attPopupStepSubjects").style.display = "none";
  bd.classList.add("show");
}

function _hidePopup() {
  _el("attPopupBackdrop")?.classList.remove("show");
}

function _renderSubjectsStep() {
  _el("attPopupStepMain").style.display = "none";
  const stepEl = _el("attPopupStepSubjects");
  stepEl.style.display = "";
  const listEl = _el("attPopupSubjectsList");
  listEl.innerHTML = _pendingSubjects.map(s => `
    <label class="att-subj-row" data-name="${_escHtml(s.name)}">
      <span class="att-subj-name">${_escHtml(s.name)}</span>
      <span class="att-subj-toggle">
        <input type="checkbox" class="att-subj-check" checked>
        <span class="att-subj-state">حضرت</span>
      </span>
    </label>`).join("");
  listEl.querySelectorAll(".att-subj-row").forEach(row => {
    const chk = row.querySelector(".att-subj-check");
    const st  = row.querySelector(".att-subj-state");
    chk.addEventListener("change", () => {
      st.textContent = chk.checked ? "حضرت" : "غبت";
      row.classList.toggle("absent", !chk.checked);
    });
  });
}

async function _saveRecord(status, subjects) {
  const uid = window.currentUser?.uid;
  if (!uid || !_pendingDate) return;
  const present = subjects.filter(s => s.status === "present").length;
  try {
    await _sql().saveRecord(_pendingDate, {
      status,
      totalSubjects: subjects.length,
      presentSubjects: present,
      absentSubjects: subjects.length - present,
      subjects,
      completedAt: new Date().toISOString()
    });
    window.toast?.("تم تسجيل حضورك بنجاح ✅");
    return true;
  } catch (e) {
    console.error(e);
    window.toast?.("حصل خطأ أثناء حفظ الحضور", "error");
    return false;
  }
}

window.__attAnswerNo = async () => {
  const savedDate = _pendingDate;
  const subjects = _pendingSubjects.map(s => ({ name: s.name, status: "absent" }));
  const ok = await _saveRecord("absent", subjects);
  _hidePopup();
  if (ok) _afterSave(savedDate);
};
window.__attAnswerYes = () => { _renderSubjectsStep(); };
window.__attSaveSubjects = async () => {
  const rows = document.querySelectorAll("#attPopupSubjectsList .att-subj-row");
  const subjects = Array.from(rows).map(r => ({
    name: r.dataset.name,
    status: r.querySelector(".att-subj-check").checked ? "present" : "absent"
  }));
  const presentCount = subjects.filter(s => s.status === "present").length;
  const status = presentCount === subjects.length ? "present" : (presentCount === 0 ? "absent" : "partial");
  const savedDate = _pendingDate;
  const ok = await _saveRecord(status, subjects);
  _hidePopup();
  if (ok) _afterSave(savedDate);
};

/* ══════════════════════════════════════════
   جانب المستخدم — سجل الحضور والغياب (المنتدى)
══════════════════════════════════════════ */
let _attRecordsCache = {}; // { "2026-08-06": {status, subjects,...} }
let _attCalMonth = null;   // {year, month} — 1-based month

let _attHistoryGeneration = 0;
let _attMonthGeneration = 0;
function _attMonthBounds(year, month) {
  const start = `${year}-${String(month).padStart(2,"0")}-01`;
  const end = `${month === 12 ? year+1 : year}-${String(month === 12 ? 1 : month+1).padStart(2,"0")}-01`;
  return {start,end};
}
async function _loadAttMonth() {
  const uid = window.currentUser?.uid, generation = ++_attMonthGeneration;
  if (!uid || !_attCalMonth) return;
  const {year,month} = _attCalMonth;
  const current = () => uid === window.currentUser?.uid && generation === _attMonthGeneration && _attCalMonth?.year === year && _attCalMonth?.month === month;
  const grid = _el("attCalGrid");
  if (grid) grid.innerHTML = `<div class="spinner"></div>`;
  try {
    const {start,end} = _attMonthBounds(year,month);
    const recs = await _sql().listRecords(start, end);
    if (!current()) return;
    _attRecordsCache = recs;
    _renderAttCalendar();
  } catch(e) {
    if (current() && grid) grid.innerHTML = `<div class="empty-state">تعذّر تحميل الشهر، حاول مرة أخرى</div>`;
  }
}
export async function loadAttendanceHistory() {
  const uid = window.currentUser?.uid, generation = ++_attHistoryGeneration;
  const statsEl = _el("attHistStats");
  if (!uid || !statsEl) return;
  statsEl.innerHTML = `<div class="spinner"></div>`;
  const { dateStr } = _cairoNow();
  const [year,month] = dateStr.split("-").map(Number);
  _attCalMonth = {year,month}; _attRecordsCache = {};
  const monthLoad = _loadAttMonth();
  try {
    const st = await _sql().recordStats();
    if (uid !== window.currentUser?.uid || generation !== _attHistoryGeneration) return;
    const presentDays = st.present, absentDays = st.absent, totalDays = st.total;
    const pct = totalDays ? Math.round((presentDays / totalDays) * 100) : 0;
    statsEl.innerHTML = `
      <div class="att-stat-card"><div class="att-stat-num good">${presentDays}</div><div class="att-stat-label">أيام حضور</div></div>
      <div class="att-stat-card"><div class="att-stat-num bad">${absentDays}</div><div class="att-stat-label">أيام غياب</div></div>
      <div class="att-stat-card"><div class="att-stat-num">${pct}%</div><div class="att-stat-label">نسبة الحضور</div></div>`;
  } catch(e) {
    if (uid === window.currentUser?.uid && generation === _attHistoryGeneration) statsEl.innerHTML = `<div class="empty-state">تعذّر تحميل الإجماليات</div>`;
  }
  await monthLoad;
}

function _statusColor(status) {
  if (status === "present") return "good";
  if (status === "partial") return "mid";
  if (status === "absent")  return "bad";
  return "none";
}

function _renderAttCalendar() {
  const wrap = _el("attCalGrid");
  const label = _el("attCalMonthLabel");
  if (!wrap || !_attCalMonth) return;
  const { year, month } = _attCalMonth;
  const monthNames = ["يناير","فبراير","مارس","أبريل","مايو","يونيو","يوليو","أغسطس","سبتمبر","أكتوبر","نوفمبر","ديسمبر"];
  if (label) label.textContent = `${monthNames[month - 1]} ${year}`;

  const firstDay = new Date(Date.UTC(year, month - 1, 1));
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startWeekday = firstDay.getUTCDay(); // 0=Sunday

  let html = `<div class="att-cal-dow-row">` +
    ["أحد","إثن","ثلا","أرب","خمي","جمع","سبت"].map(d => `<div class="att-cal-dow">${d}</div>`).join("") +
    `</div><div class="att-cal-days">`;

  for (let i = 0; i < startWeekday; i++) html += `<div class="att-cal-cell empty"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const ds = `${year}-${String(month).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
    const rec = _attRecordsCache[ds];
    const cls = rec ? _statusColor(rec.status) : "none";
    html += `<div class="att-cal-cell ${cls}" onclick="window.__attShowDayDetail('${ds}')">${d}</div>`;
  }
  html += `</div>`;
  wrap.innerHTML = html;
  _el("attDayDetail").innerHTML = "";
}

window.__attCalPrevMonth = () => {
  if (!_attCalMonth) return;
  _attCalMonth.month--; if (_attCalMonth.month < 1) { _attCalMonth.month = 12; _attCalMonth.year--; }
  _loadAttMonth();
};
window.__attCalNextMonth = () => {
  if (!_attCalMonth) return;
  _attCalMonth.month++; if (_attCalMonth.month > 12) { _attCalMonth.month = 1; _attCalMonth.year++; }
  _loadAttMonth();
};
window.__attDeleteDay = async (ds) => {
  if (!ds) return;
  const ok = window.confirmDelete ? await window.confirmDelete("سجل حضور يوم " + ds + " (لا يمكن الرجوع)") : window.confirm("مسح سجل حضور " + ds + "؟ لا يمكن الرجوع.");
  if (!ok) return;
  try {
    const res = await _sql().deleteRecord(ds);
    if (!res || !res.deleted) { window.toast?.("مفيش سجل اتمسح", "error"); return; }
    delete _attRecordsCache[ds];
    _renderAttCalendar();
    window.__attShowDayDetail(ds);
    loadAttendanceHistory();
    window.toast?.("اتمسح سجل الحضور نهائيًا", "success");
  } catch (e) {
    window.toast?.("تعذّر مسح السجل", "error");
  }
};

window.__attShowDayDetail = (ds) => {
  const wrap = _el("attDayDetail");
  if (!wrap) return;
  const rec = _attRecordsCache[ds];
  if (!rec) { wrap.innerHTML = `<div class="empty-state">لا يوجد سجل لهذا اليوم</div>`; return; }
  const subjRows = (rec.subjects || []).map(s => `
    <div class="att-detail-subj ${s.status === "present" ? "good" : "bad"}">
      <i class="fa-solid ${s.status === "present" ? "fa-check" : "fa-xmark"}"></i> ${_escHtml(s.name)}
    </div>`).join("");
  const _canDelete = !!window.currentUser;
  wrap.innerHTML = `
    <div class="att-detail-title">${ds}</div>
    <div class="att-detail-summary">الحضور: ${rec.presentSubjects || 0} — الغياب: ${rec.absentSubjects || 0}
      ${_canDelete ? `<button class="att-del-btn" onclick="window.__attDeleteDay('${ds}')"><i class="fa-solid fa-trash"></i> مسح سجل الحضور</button>` : ""}
    </div>
    <div class="att-detail-subjects">${subjRows || "<div class='empty-state'>غياب كامل هذا اليوم</div>"}</div>`;
};

/* ══════════════════════════════════════════
   الجسر إلى window — الصفحة بتنادي الدالتين دول من خارج الموديول
   (i-authstate عند الدخول، f-nav-chatpage عند فتح تاب الحضور)
══════════════════════════════════════════ */
window.checkAttendancePopup = checkAttendancePopup;
window.loadAttendanceHistory = loadAttendanceHistory;
