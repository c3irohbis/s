/**
 * ══════════════════════════════════════════
 *   الجدول الدراسي — World-scoped: جدول مستقل لكل عالم (worldId)
 *   المالك/الأدمن: إضافة/تعديل/حذف/تعطيل محاضرات عالمهم (activeWorldContext())
 *   المستخدم العادي: قراءة فقط — لعالمه فقط، يشوف الأيام اللي فيها محاضرات بس
 *
 *   ▸ المصدر الوحيد: studySchedule/{lectureId}
 *       { subject, day, startTime, endTime, reminderMinutes, enabled,
 *         createdAt, updatedAt, updatedBy }
 *     day: sat|sun|mon|tue|wed|thu|fri
 *     startTime/endTime: "HH:MM" بصيغة 24 ساعة (للفرز والحساب)
 *     reminderMinutes: قيمة تنبيه المحاضرة (0 = بدون تنبيه)
 *       — ملحوظة: التنبيه الفعلي لليوم (إشعار واحد فقط) بيتحسب من
 *         reminderMinutes الخاص بأول محاضرة مفعّلة في اليوم. حساب
 *         الوقت الفعلي وإرسال الإشعار تلقائيًا (حتى لو الموقع مقفول)
 *         محتاج Cloud Function مجدولة من السيرفر — مؤجّل حاليًا باتفاق
 *         مسبق، ومش موجود في هذا الملف. الملف ده بيبني الجدول والإدارة فقط.
 *     لا يوجد batchId ولا userId — لكن worldId إلزامي الآن (World Isolation)،
 *     ولا يمكن تغييره بعد الإنشاء.
 *
 *   ▸ Firestore Rules المطلوبة (World Isolation — مُعدَّلة محليًا، غير منشورة بعد):
 *       create: worldId إلزامي ومطابق لعالم الأدمن (أو غير فارغ للأونر).
 *       update: يمنع تغيير worldId. delete: بنفس شرط ملكية العالم.
 *       read: يبقى isSignedIn() عام — الفلترة في هذا الملف وحده.
 * ══════════════════════════════════════════
 */

(function () {
  "use strict";
  if (window.__studyScheduleModuleLoaded) return;
  window.__studyScheduleModuleLoaded = true;

  const _FB = "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
  const COL = "studySchedule";

  const DAYS = [
    { key: "sat", label: "السبت" },
    { key: "sun", label: "الأحد" },
    { key: "mon", label: "الاثنين" },
    { key: "tue", label: "الثلاثاء" },
    { key: "wed", label: "الأربعاء" },
    { key: "thu", label: "الخميس" },
    { key: "fri", label: "الجمعة" },
  ];

  const REMINDER_OPTIONS = [
    { value: 0, label: "بدون تنبيه" },
    { value: 15, label: "قبل 15 دقيقة" },
    { value: 30, label: "قبل 30 دقيقة" },
    { value: 60, label: "قبل ساعة" },
    { value: 120, label: "قبل ساعتين" },
    { value: 180, label: "قبل 3 ساعات" },
    { value: 240, label: "قبل 4 ساعات" },
    { value: "custom", label: "وقت مخصص" },
  ];

  async function _fs() {
    if (!window.db) throw new Error("Firebase غير متاح");
    return { db: window.db, ...(await import(_FB)) };
  }
  function _esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function _isAdmin() { return !!(window.isAdmin && window.isAdmin()); }
  function _num(v) { const n = Number(v); return isFinite(n) ? n : 0; }

  function _fmtTime(hhmm) {
    if (!hhmm || hhmm.indexOf(":") === -1) return "";
    const [hStr, mStr] = hhmm.split(":");
    let h = _num(hStr), m = _num(mStr);
    const period = h >= 12 ? "م" : "ص";
    let h12 = h % 12; if (h12 === 0) h12 = 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period === "ص" ? "صباحًا" : "مساءً"}`;
  }
  function _reminderLabel(mins) {
    mins = _num(mins);
    if (!mins) return "بدون تنبيه";
    const known = REMINDER_OPTIONS.find((o) => o.value === mins);
    if (known) return known.label;
    const h = Math.floor(mins / 60), m = mins % 60;
    if (h && m) return `قبل ${h} ساعة و${m} دقيقة`;
    if (h) return `قبل ${h} ساعة`;
    return `قبل ${m} دقيقة`;
  }

  let _view = "home";      // home | form
  let _lectures = [];      // كل المحاضرات (زي ما هي في Firestore)
  let _draft = null;       // نموذج الإضافة/التعديل
  let _loaded = false;
  let _loadGeneration = 0;
  let _attLink = null;     // attendanceSettings/{worldId}.useStudySchedule (null = غير معروف/غير متاح → الصف مخفي)
  let _attLinkWid = null;  // العالم الذي تخصه قيمة _attLink (لو تغيّر العالم النشط يُخفى الصف ولا يُكتب شيء)

  function _root() { return document.getElementById("study-schedule-app-root"); }
  function _body() { return document.getElementById("ssBody"); }

  function _buildShell() {
    const root = _root();
    if (!root) return;
    root.innerHTML = `
      <div class="ss-overlay" onclick="window.StudyScheduleModule._back()"></div>
      <div class="ss-sheet">
        <div class="ss-header">
          <button class="ss-back-btn" onclick="window.StudyScheduleModule._back()"><i class="fa-solid fa-arrow-right"></i> رجوع</button>
          <div class="ss-title"><i class="fa-solid fa-calendar-week"></i> <span id="ssTitleText">الجدول الدراسي</span></div>
          ${_isAdmin() ? `<button class="ss-add-btn" onclick="window.StudyScheduleModule._newLecture()"><i class="fa-solid fa-plus"></i></button>` : ""}
        </div>
        <div class="ss-body" id="ssBody"><div class="ss-loading"><div class="ss-spin"></div></div></div>
      </div>`;
  }
  function _setTitle(t) { const el = document.getElementById("ssTitleText"); if (el) el.textContent = t; }
  function _syncAddBtn() {
    const wrap = document.querySelector(".ss-header");
    if (!wrap) return;
    let btn = wrap.querySelector(".ss-add-btn");
    if (_isAdmin() && _view === "home") {
      if (!btn) {
        btn = document.createElement("button");
        btn.className = "ss-add-btn";
        btn.innerHTML = '<i class="fa-solid fa-plus"></i>';
        btn.onclick = () => window.StudyScheduleModule._newLecture();
        wrap.appendChild(btn);
      }
    } else if (btn) btn.remove();
  }

  /* ─────────────────────────────────────────
     تحميل البيانات
  ───────────────────────────────────────── */
  async function _load() {
    const generation = ++_loadGeneration;
    const body = _body();
    if (body) body.innerHTML = `<div class="ss-loading"><div class="ss-spin"></div></div>`;
    try {
      const { db, collection, getDocs, query, where } = await _fs();
      // ✅ World Isolation: activeWorldContext() هو المصدر الوحيد للعالم للجميع (بما فيهم الأونر).
      // عناصر بلا worldId (قديمة) لا تُفترض تابعة لأي عالم، فتُستبعد من الجميع بلا استثناء.
      const _worldId = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
      const uid = window.currentUser?.uid;
      const { getSchedule } = await import("./schedule-repository.js?v=2");
      const snap = await getSchedule(db, _worldId, uid);
      if (generation !== _loadGeneration || uid !== window.currentUser?.uid || _worldId !== _curWid()) return;
      _lectures = [];
      snap.forEach((d) => { const data = d.data(); if (_worldId && data.worldId === _worldId) _lectures.push({ id: d.id, ...data }); });
      _loaded = true;
      await _loadAttLink();
      if (generation !== _loadGeneration || uid !== window.currentUser?.uid || _worldId !== _curWid()) return;
      _renderHome();
      if (window.__BLISS_STUDYSCHEDULE_MODE !== 'firebase') window.StudyScheduleSQL.markViewed(_worldId, uid);
    } catch (e) {
      if (generation !== _loadGeneration) return;
      if (body) body.innerHTML = `<div class="ss-empty"><div class="ss-empty-title">تعذّر تحميل الجدول الدراسي</div></div>`;
    }
  }

  /* ─────────────────────────────────────────
     ربط الحضور والغياب بهذا الجدول (أدمن/مالك فقط)
     ▸ المفتاح: attendanceSettings/{worldId}.useStudySchedule — حقل واحد بـ merge، لا يمس enabled ولا أي حقل آخر.
     ▸ true → الحضور يقرأ حصصه من studySchedule مباشرة (بدون نسخ). false/غير موجود → النظام اليدوي الحالي.
  ───────────────────────────────────────── */
  const _curWid = () => (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
  const _SQL_KEYS = ["subject", "day", "startTime", "endTime", "subject2", "startTime2", "endTime2", "reminderMinutes", "enabled"];
  const _sqlData = (src) => { const o = {}; _SQL_KEYS.forEach((k) => { if (src[k] !== undefined && src[k] !== null) o[k] = src[k]; }); return o; };
  const _revOf = (id) => { const r = _lectures.find((x) => x.id === id)?.__revision; if (!Number.isInteger(r) || r < 1) throw new Error('studyschedule-missing-revision'); return r; };

  async function _loadAttLink() {
    _attLink = null; _attLinkWid = null;
    if (!_isAdmin()) return;
    try {
      const wid = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
      if (!wid) return;
      const sql = window.AttendanceSQL;
      if (!sql || !sql.enabled()) throw new Error("attendance-sql-unavailable");
      const cfg = await sql.getConfig();
      _attLink = !!cfg.settings && cfg.settings.useStudySchedule === true;
      _attLinkWid = wid;
    } catch (e) { _attLink = null; _attLinkWid = null; }
  }

  function _attLinkRow() {
    if (!_isAdmin() || _attLink === null || _attLinkWid !== _curWid()) return "";
    return `
      <label class="ss-toggle-row" style="margin-top:0;margin-bottom:12px;">
        <span>الحضور والغياب</span>
        <span class="ss-toggle-switch ${_attLink ? "on" : ""}" onclick="window.StudyScheduleModule._toggleAttendance()">
          <span class="ss-toggle-knob"></span>
        </span>
        <span class="ss-toggle-label">${_attLink ? "مفعّل" : "متوقف"}</span>
      </label>
      <div class="ss-hint-inline" style="margin:-6px 0 12px;">عند التفعيل يأخذ الحضور والغياب حصصه من هذا الجدول (يعمل فقط لو نظام الحضور نفسه مفعّل).</div>`;
  }

  window.StudyScheduleModule = window.StudyScheduleModule || {};
  window.StudyScheduleModule._toggleAttendance = async function () {
    if (!_isAdmin() || _attLink === null) return;
    const wid = _curWid();
    if (!wid || wid !== _attLinkWid) { window.toast?.("لا يوجد عالم نشط — تعذّر الحفظ", "error"); return; }
    const next = !_attLink;
    try {
      const sql = window.AttendanceSQL;
      if (!sql || !sql.enabled()) throw new Error("attendance-sql-unavailable");
      await sql.setSettings({ useStudySchedule: next });
      _attLink = next;
      window.__attSetLinked?.(next); // يحدّث قفل/ملاحظة جدول الحضور اليدوي فورًا
      window.toast?.(next ? "تم ربط الحضور والغياب بالجدول الدراسي" : "تم إيقاف الربط — عاد الحضور للجدول اليدوي");
    } catch (e) { window.toast?.("حصل خطأ — لم يتغير الربط", "error"); }
    _renderHome();
  };

  const _JSDAY_TO_KEY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  function _todayKey() { return _JSDAY_TO_KEY[new Date().getDay()]; }
  function _nowHHMM() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function _groupByDay(list) {
    const map = {};
    DAYS.forEach((d) => (map[d.key] = []));
    list.forEach((l) => { if (map[l.day]) map[l.day].push(l); });
    DAYS.forEach((d) => map[d.key].sort((a, b) => (a.startTime || "").localeCompare(b.startTime || "")));
    return DAYS.filter((d) => map[d.key].length).map((d) => ({ key: d.key, label: d.label, lectures: map[d.key] }));
  }

  /* ─────────────────────────────────────────
     الرئيسية: عرض الجدول (للجميع) + أدوات الإدارة (للأدمن فقط)
  ───────────────────────────────────────── */
  function _renderHome() {
    _view = "home"; _draft = null;
    _setTitle("الجدول الدراسي");
    _syncAddBtn();
    const body = _body();
    if (!body) return;
    const admin = _isAdmin();
    // المستخدم العادي يشوف المحاضرات المفعّلة فقط — الأدمن يشوف الكل (مع حالة كل محاضرة)
    const visible = admin ? _lectures : _lectures.filter((l) => l.enabled !== false);
    const grouped = _groupByDay(visible);

    if (!grouped.length) {
      body.innerHTML = _attLinkRow() + `
        <div class="ss-empty">
          <div class="ss-empty-icon"><i class="fa-solid fa-calendar-xmark"></i></div>
          <div class="ss-empty-title">${admin ? "لسه مفيش محاضرات مضافة" : "لا يوجد جدول دراسي متاح حاليًا"}</div>
          ${admin ? `<button class="ss-btn-primary" onclick="window.StudyScheduleModule._newLecture()"><i class="fa-solid fa-plus"></i> إضافة محاضرة</button>` : ""}
        </div>`;
      return;
    }

    body.innerHTML = _attLinkRow() + `
      <div class="ss-days">
        ${grouped.map((g) => {
          const isToday = g.key === _todayKey();
          return `
          <div class="ss-day-block ${isToday ? "ss-day-today" : ""}">
            <div class="ss-day-title">${_esc(g.label)}${isToday ? `<span class="ss-today-badge">اليوم</span>` : ""}</div>
            <div class="ss-lect-list">
              ${g.lectures.map((l) => _renderLectureRow(l, admin, isToday)).join("")}
            </div>
          </div>`;
        }).join("")}
      </div>`;
    _scheduleLiveRefresh();
  }

  function _lectSubBlock(subject, startTime, endTime, isLive) {
    return `
      <div class="ss-lect-sub-block ${isLive ? "ss-live" : ""}">
        <div class="ss-lect-time">${_esc(_fmtTime(startTime))}${endTime ? ` – ${_esc(_fmtTime(endTime))}` : ""}</div>
        <div class="ss-lect-main">
          <div class="ss-lect-subject">${_esc(subject)}</div>
        </div>
        ${isLive ? `<span class="ss-live-dot" title="شغّالة دلوقتي"></span>` : ""}
      </div>`;
  }

  function _isNowInRange(isToday, startTime, endTime) {
    if (!isToday || !startTime || !endTime) return false;
    const now = _nowHHMM();
    return now >= startTime && now < endTime;
  }

  function _renderLectureRow(l, admin, isToday) {
    const paused = l.enabled === false;
    const hasSecond = !!(l.subject2 && l.startTime2);
    const live1 = !paused && _isNowInRange(isToday, l.startTime, l.endTime);
    const live2 = hasSecond && !paused && _isNowInRange(isToday, l.startTime2, l.endTime2);
    return `
      <div class="ss-lect-row ${hasSecond ? "ss-two" : ""} ${paused ? "ss-paused" : ""} ${(live1 || live2) ? "ss-row-live" : ""}">
        <div class="ss-lect-blocks ${hasSecond ? "ss-lect-blocks-two" : ""}">
          ${_lectSubBlock(l.subject, l.startTime, l.endTime, live1)}
          ${hasSecond ? `<div class="ss-lect-divider"></div>${_lectSubBlock(l.subject2, l.startTime2, l.endTime2, live2)}` : ""}
        </div>
        ${admin ? `<div class="ss-lect-reminder"><i class="fa-solid fa-bell"></i> تنبيه اليوم: ${_esc(_reminderLabel(l.reminderMinutes))}${paused ? " · متوقفة" : ""}</div>` : ""}
        ${admin ? `
          <div class="ss-lect-actions">
            <button class="ss-mini-btn" title="تعديل" onclick="window.StudyScheduleModule._editLecture('${l.id}')"><i class="fa-solid fa-pen"></i></button>
            <button class="ss-mini-btn" title="${paused ? "تفعيل" : "إيقاف"}" onclick="window.StudyScheduleModule._toggle('${l.id}')"><i class="fa-solid ${paused ? "fa-play" : "fa-pause"}"></i></button>
            <button class="ss-mini-btn ss-danger" title="حذف" onclick="window.StudyScheduleModule._delete('${l.id}')"><i class="fa-solid fa-trash"></i></button>
          </div>` : ""}
      </div>`;
  }

  /* ─────────────────────────────────────────
     نموذج الإضافة / التعديل (أدمن/مالك فقط)
  ───────────────────────────────────────── */
  window.StudyScheduleModule = window.StudyScheduleModule || {};

  window.StudyScheduleModule._newLecture = function () {
    if (!_isAdmin()) return;
    _draft = { id: null, subject: "", day: "", startTime: "", endTime: "", subject2: "", startTime2: "", endTime2: "", reminderMinutes: 0, reminderCustomH: "", reminderCustomM: "", enabled: true };
    _view = "form";
    _setTitle("إضافة محاضرة");
    _syncAddBtn();
    _renderForm();
  };

  window.StudyScheduleModule._editLecture = function (id) {
    if (!_isAdmin()) return;
    const l = _lectures.find((x) => x.id === id);
    if (!l) return;
    const known = REMINDER_OPTIONS.some((o) => o.value === _num(l.reminderMinutes));
    _draft = {
      id: l.id, subject: l.subject || "", day: l.day || "sat",
      startTime: l.startTime || "", endTime: l.endTime || "",
      subject2: l.subject2 || "", startTime2: l.startTime2 || "", endTime2: l.endTime2 || "",
      reminderMinutes: known ? _num(l.reminderMinutes) : "custom",
      reminderCustomH: known ? "" : String(Math.floor(_num(l.reminderMinutes) / 60) || ""),
      reminderCustomM: known ? "" : String(_num(l.reminderMinutes) % 60 || ""),
      enabled: l.enabled !== false,
    };
    _view = "form";
    _setTitle("تعديل محاضرة");
    _syncAddBtn();
    _renderForm();
  };

  function _renderForm() {
    const body = _body();
    if (!body || !_draft) return;
    const isCustom = _draft.reminderMinutes === "custom";
    body.innerHTML = `
      <div class="ss-form">
        <label class="ss-label">اسم المادة</label>
        <input class="ss-select" id="ssFSubject" type="text" placeholder="مثال: برمجة" value="${_esc(_draft.subject)}"
          oninput="window.StudyScheduleModule._setField('subject', this.value)">

        <label class="ss-label">اليوم</label>
        <select class="ss-select" id="ssFDay" onchange="window.StudyScheduleModule._setField('day', this.value)">
          <option value="" ${!_draft.day ? "selected" : ""} disabled>اختر اليوم</option>
          ${DAYS.map((d) => `<option value="${d.key}" ${_draft.day === d.key ? "selected" : ""}>${d.label}</option>`).join("")}
        </select>

        <div class="ss-row2">
          <div>
            <label class="ss-label">وقت البداية</label>
            <input class="ss-select" id="ssFStart" type="time" value="${_esc(_draft.startTime)}"
              onchange="window.StudyScheduleModule._setField('startTime', this.value)">
          </div>
          <div>
            <label class="ss-label">وقت النهاية (اختياري)</label>
            <input class="ss-select" id="ssFEnd" type="time" value="${_esc(_draft.endTime)}"
              onchange="window.StudyScheduleModule._setField('endTime', this.value)">
          </div>
        </div>

        <div class="ss-sub2-block">
          <label class="ss-label ss-label-sub2">مادة ثانية في نفس الكرت <span class="ss-hint-inline">(اختياري — لو فيه مادتين في نفس الميعاد)</span></label>
          <input class="ss-select" id="ssFSubject2" type="text" placeholder="اسم المادة الثانية" value="${_esc(_draft.subject2)}"
            oninput="window.StudyScheduleModule._setField('subject2', this.value)">
          <div class="ss-row2">
            <div>
              <label class="ss-label">وقت البداية</label>
              <input class="ss-select" id="ssFStart2" type="time" value="${_esc(_draft.startTime2)}"
                onchange="window.StudyScheduleModule._setField('startTime2', this.value)">
            </div>
            <div>
              <label class="ss-label">وقت النهاية (اختياري)</label>
              <input class="ss-select" id="ssFEnd2" type="time" value="${_esc(_draft.endTime2)}"
                onchange="window.StudyScheduleModule._setField('endTime2', this.value)">
            </div>
          </div>
        </div>

        <label class="ss-label">تنبيه اليوم <span class="ss-hint-inline">(بيتحسب على أول محاضرة مفعّلة في اليوم)</span></label>
        <select class="ss-select" id="ssFReminder" onchange="window.StudyScheduleModule._setReminderPreset(this.value)">
          ${REMINDER_OPTIONS.map((o) => `<option value="${o.value}" ${String(_draft.reminderMinutes) === String(o.value) ? "selected" : ""}>${o.label}</option>`).join("")}
        </select>
        ${isCustom ? `
          <div class="ss-row2">
            <div>
              <label class="ss-label">ساعات</label>
              <input class="ss-select" type="number" inputmode="numeric" min="0" placeholder="0" value="${_esc(_draft.reminderCustomH)}"
                oninput="window.StudyScheduleModule._setField('reminderCustomH', this.value)">
            </div>
            <div>
              <label class="ss-label">دقائق</label>
              <input class="ss-select" type="number" inputmode="numeric" min="0" max="59" placeholder="0" value="${_esc(_draft.reminderCustomM)}"
                oninput="window.StudyScheduleModule._setField('reminderCustomM', this.value)">
            </div>
          </div>` : ""}

        <label class="ss-toggle-row">
          <span>حالة المحاضرة</span>
          <span class="ss-toggle-switch ${_draft.enabled ? "on" : ""}" onclick="window.StudyScheduleModule._toggleDraftEnabled()">
            <span class="ss-toggle-knob"></span>
          </span>
          <span class="ss-toggle-label">${_draft.enabled ? "مفعّلة" : "متوقفة"}</span>
        </label>

        <div class="ss-actions">
          <button class="ss-btn-primary" onclick="window.StudyScheduleModule._save()"><i class="fa-solid fa-floppy-disk"></i> حفظ</button>
          <button class="ss-btn-cancel" onclick="window.StudyScheduleModule._cancelForm()">إلغاء</button>
        </div>
      </div>`;
  }

  window.StudyScheduleModule._setField = function (k, v) { if (_draft) _draft[k] = v; };
  window.StudyScheduleModule._setReminderPreset = function (v) {
    if (!_draft) return;
    _draft.reminderMinutes = v === "custom" ? "custom" : _num(v);
    _renderForm();
  };
  window.StudyScheduleModule._toggleDraftEnabled = function () {
    if (!_draft) return;
    _draft.enabled = !_draft.enabled;
    _renderForm();
  };

  window.StudyScheduleModule._save = async function () {
    if (!_isAdmin() || !_draft) return;
    const subject = (_draft.subject || "").trim();
    if (!subject) { window.toast?.("اكتب اسم المادة", "error"); return; }
    if (!_draft.day) { window.toast?.("اختر اليوم", "error"); return; }
    if (!_draft.startTime) { window.toast?.("اختر وقت البداية", "error"); return; }
    if (_draft.endTime && _draft.endTime <= _draft.startTime) {
      window.toast?.("وقت النهاية لازم يكون بعد وقت البداية", "error"); return;
    }
    const subject2 = (_draft.subject2 || "").trim();
    if (subject2 && !_draft.startTime2) { window.toast?.("اختر وقت بداية المادة الثانية", "error"); return; }
    if (!subject2 && _draft.startTime2) { window.toast?.("اكتب اسم المادة الثانية", "error"); return; }
    if (_draft.startTime2 && _draft.endTime2 && _draft.endTime2 <= _draft.startTime2) {
      window.toast?.("وقت نهاية المادة الثانية لازم يكون بعد وقت بدايتها", "error"); return;
    }
    let reminderMinutes = _draft.reminderMinutes;
    if (reminderMinutes === "custom") {
      const h = _num(_draft.reminderCustomH), m = _num(_draft.reminderCustomM);
      reminderMinutes = h * 60 + m;
      if (reminderMinutes <= 0) { window.toast?.("حدّد وقت تنبيه مخصص صحيح", "error"); return; }
    }
    const payload = {
      subject, day: _draft.day, startTime: _draft.startTime, endTime: _draft.endTime || "",
      subject2, startTime2: subject2 ? _draft.startTime2 : "", endTime2: subject2 ? (_draft.endTime2 || "") : "",
      reminderMinutes: _num(reminderMinutes), enabled: !!_draft.enabled,
      updatedAt: undefined, updatedBy: window.currentUser?.uid || "",
    };
    const btn = document.querySelector(".ss-btn-primary");
    if (btn) btn.disabled = true;
    try {
      const SQL = window.__BLISS_STUDYSCHEDULE_MODE !== 'firebase' ? window.StudyScheduleSQL : null;
      if (SQL) {
        const data = _sqlData(payload), _w = _curWid();
        if (!_w) { window.toast?.("لا يوجد عالم نشط — تعذّر الحفظ", "error"); if (btn) btn.disabled = false; return; }
        if (_draft.id) await SQL.update(_draft.id, data, _revOf(_draft.id), _w); else await SQL.create(data, _w);
        window.toast?.("تم الحفظ بنجاح ✓");
        await _load();
        return;
      }
      const { db, doc, addDoc, updateDoc, collection, serverTimestamp } = await _fs();
      payload.updatedAt = serverTimestamp();
      if (_draft.id) {
        // Update: worldId غير موجود أصلاً في payload هنا — لا يُغيَّر أبدًا بعد الإنشاء.
        await updateDoc(doc(db, COL, _draft.id), payload);
      } else {
        // ✅ World Isolation: worldId إلزامي عند الإنشاء — activeWorldContext() هو المصدر الوحيد.
        const _worldId = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
        if (!_worldId) {
          window.toast?.("لا يوجد عالم نشط — تعذّر الحفظ", "error");
          if (btn) btn.disabled = false;
          return;
        }
        payload.createdAt = serverTimestamp();
        payload.createdBy = window.currentUser?.uid || "";
        payload.worldId = _worldId;
        await addDoc(collection(db, COL), payload);
      }
      window.toast?.("تم الحفظ بنجاح ✓");
      await _load();
    } catch (e) {
      window.toast?.("فشل الحفظ — حاول مرة أخرى", "error");
      if (btn) btn.disabled = false;
    }
  };

  window.StudyScheduleModule._cancelForm = function () { _renderHome(); };

  window.StudyScheduleModule._toggle = async function (id) {
    if (!_isAdmin()) return;
    const l = _lectures.find((x) => x.id === id);
    if (!l) return;
    try {
      if (window.__BLISS_STUDYSCHEDULE_MODE !== 'firebase') {
        await window.StudyScheduleSQL.update(id, _sqlData({ ...l, enabled: l.enabled === false }), _revOf(id), _curWid());
        await _load();
        return;
      }
      const { db, doc, updateDoc, serverTimestamp } = await _fs();
      await updateDoc(doc(db, COL, id), { enabled: l.enabled === false, updatedAt: serverTimestamp(), updatedBy: window.currentUser?.uid || "" });
      await _load();
    } catch (e) { window.toast?.("تعذّر تحديث الحالة", "error"); }
  };

  window.StudyScheduleModule._delete = async function (id) {
    if (!_isAdmin()) return;
    const _okDel = (typeof window._appConfirm === "function")
      ? await window._appConfirm("حذف المحاضرة", "حذف هذه المحاضرة نهائيًا؟")
      : window.confirm("حذف هذه المحاضرة نهائيًا؟");
    if (!_okDel) return;
    // ✅ World Isolation: فحص ملكية العالم قبل الحذف — نفس منطق deleteItem بباقي الميزات. الأونر معفى.
    if (!(window.isOwner && window.isOwner())) {
      const l = _lectures.find((x) => x.id === id);
      const _myWorld = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
      if (!l || !l.worldId || l.worldId !== _myWorld) {
        window.toast?.("غير مصرح — هذا العنصر لا يتبع عالمك", "error");
        return;
      }
    }
    try {
      if (window.__BLISS_STUDYSCHEDULE_MODE !== 'firebase') {
        await window.StudyScheduleSQL.remove(id, _revOf(id), _curWid());
        window.toast?.("تم الحذف");
        await _load();
        return;
      }
      const { db, doc, deleteDoc } = await _fs();
      await deleteDoc(doc(db, COL, id));
      window.toast?.("تم الحذف");
      await _load();
    } catch (e) { window.toast?.("فشل الحذف", "error"); }
  };

  let _liveTimer = null;
  function _scheduleLiveRefresh() {
    if (_liveTimer) return;
    _liveTimer = setInterval(() => {
      const root = _root();
      if (!root || !root.classList.contains("ss-open") || _view !== "home") return;
      _renderHome();
    }, 30000);
  }
  function _clearLiveRefresh() {
    if (_liveTimer) { clearInterval(_liveTimer); _liveTimer = null; }
  }

  /* ─────────────────────────────────────────
     رجوع / فتح / إغلاق
  ───────────────────────────────────────── */
  window.StudyScheduleModule._back = function () {
    if (_view === "form") { _renderHome(); return; }
    window.StudyScheduleModule.close();
  };

  window.StudyScheduleModule.open = function () {
    const root = _root();
    if (!root) return;
    root.classList.add("ss-open");
    root.style.display = "flex";
    _buildShell();
    // Reuse the active reminder snapshot, not this module's potentially old array.
    _load();
  };

  window.StudyScheduleModule.close = function () {
    const root = _root();
    if (!root) return;
    root.classList.remove("ss-open");
    root.style.display = "none";
    root.innerHTML = "";
    _view = "home"; _draft = null;
    _clearLiveRefresh();
  };
})();
