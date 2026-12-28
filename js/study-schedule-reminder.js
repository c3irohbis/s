/**
 * ══════════════════════════════════════════
 *   تنبيه الجدول الدراسي — داخل الموقع (المرحلة الحالية)
 *   ══════════════════════════════════════════
 *   مستقل تمامًا عن موديول العرض/الإدارة (js/study-schedule.js)،
 *   بيشتغل تلقائيًا بعد تسجيل الدخول (زي js/quick-notifications.js بالظبط)
 *   عشان التنبيه يوصل للمستخدم حتى لو مفتحش كارت "الجدول الدراسي" أبدًا.
 *
 *   القاعدة: تنبيه واحد فقط لكل يوم دراسي، مبني على أول محاضرة
 *   مفعّلة في اليوم + reminderMinutes الخاص بيها (اللي الأدمن/المالك
 *   بيتحكموا فيه من نموذج الإضافة/التعديل في study-schedule.js).
 *
 *   ▸ المرحلة دي: تنبيه محلي (in-app toast) فقط، ومحسوب بالكامل
 *     من طرف العميل (Client) طول ما التبويب مفتوح — مفيش أي كتابة
 *     في fcmNotifications ولا أي Push حقيقي هنا.
 *   ▸ المرحلة القادمة (لاحقًا): نفس منطق الحساب ده (أول محاضرة +
 *     reminderMinutes) هيتنقل لـ Cloud Function مجدولة تستخدم نظام
 *     FCM الموجود بالفعل في الموقع، عشان يوصل الإشعار حتى لو الموقع
 *     مقفول. علشان كده كل منطق "حساب موعد التنبيه" هنا معزول في
 *     دالة واحدة (_computeTodayReminder) قابلة لإعادة الاستخدام/النقل
 *     زي ما هي بدون تعديل باقي الملف.
 *   ▸ لا يوجد تعديل على js/study-schedule.js ولا firestore.rules —
 *     بيستخدم نفس مجموعة studySchedule بقاعدة القراءة الموجودة بالفعل.
 * ══════════════════════════════════════════
 */

(function () {
  "use strict";
  if (window.__ssReminderLoaded) return;
  window.__ssReminderLoaded = true;

  const _FB = "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
  const _FB_AUTH = "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
  const COL = "studySchedule";
  // Date.getDay(): 0=الأحد … 6=السبت
  const JS_DAY_TO_KEY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

  let _lectures = [];
  let _timer = null;
  let _dayWatcherStarted = false;
  let _authWatcherStarted = false; // منع تشغيل أكثر من onAuthStateChanged واحد لنفس الموديول
  let _authUid = null;             // uid الحساب اللي الـlistener الحالي شغال عليه (null = مفيش حساب)
  let _unsub = null;               // دالة إلغاء onSnapshot الحالي (لو موجود)
  let _listeningWorldId = null;    // العالم اللي الـlistener الحالي مربوط بيه فعليًا
  let _gen = 0;                    // رقم جيل الحالة — أي retry/callback قديم من جيل سابق يتجاهل تلقائيًا

  function _num(v) { const n = Number(v); return isFinite(n) ? n : 0; }
  function _todayDateStr() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }
  function _storageKey() { return "bis_ss_reminder_shown_" + _todayDateStr(); }
  function _alreadyShownToday() {
    try { return localStorage.getItem(_storageKey()) === "1"; } catch (e) { return false; }
  }
  function _markShownToday() {
    try { localStorage.setItem(_storageKey(), "1"); } catch (e) {}
  }
  function _fmtTime12(hhmm) {
    if (!hhmm || hhmm.indexOf(":") === -1) return "";
    const [hStr, mStr] = hhmm.split(":");
    let h = _num(hStr), m = _num(mStr);
    const isPM = h >= 12;
    let h12 = h % 12; if (h12 === 0) h12 = 12;
    return `${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${isPM ? "مساءً" : "صباحًا"}`;
  }

  /* ─────────────────────────────────────────
     منطق حساب تنبيه اليوم — معزول عمدًا هنا
     عشان ينتقل زي ما هو لـ Cloud Function لاحقًا
  ───────────────────────────────────────── */
  function _computeTodayReminder(lectures, now) {
    const key = JS_DAY_TO_KEY[now.getDay()];
    const todays = lectures
      .filter((l) => l.day === key && l.enabled !== false && l.startTime)
      .sort((a, b) => a.startTime.localeCompare(b.startTime));
    if (!todays.length) return null;
    const first = todays[0];
    const reminderMinutes = _num(first.reminderMinutes);
    if (!reminderMinutes) return null; // بدون تنبيه لهذا اليوم

    const [sh, sm] = first.startTime.split(":").map(Number);
    const startDate = new Date(now);
    startDate.setHours(sh, sm, 0, 0);
    const reminderDate = new Date(startDate.getTime() - reminderMinutes * 60000);

    return { first, count: todays.length, startDate, reminderDate };
  }

  function _scheduleCheck() {
    if (_timer) { clearTimeout(_timer); _timer = null; }
    const now = new Date();
    const info = _computeTodayReminder(_lectures, now);
    if (!info) return;
    if (now >= info.startDate) return;      // المحاضرة الأولى بدأت خلاص — فات الأوان
    if (_alreadyShownToday()) return;        // إشعار اليوم اتعرض قبل كده

    if (now >= info.reminderDate) {
      _fire(info);
      return;
    }
    const delay = info.reminderDate.getTime() - now.getTime();
    _timer = setTimeout(_scheduleCheck, Math.min(delay, 2147483000));
  }

  function _fire(info) {
    _markShownToday();
    const timeLabel = _fmtTime12(info.first.startTime);
    const title = "الجدول الدراسي";
    const body = info.count > 1
      ? `لديك ${info.count} محاضرات اليوم. تبدأ أول محاضرة الساعة ${timeLabel}.`
      : `لديك محاضرة اليوم. تبدأ الساعة ${timeLabel}.`;
    if (typeof window.showInAppNotif === "function") {
      window.showInAppNotif(title, body, { type: "studySchedule" }, function () {
        window.StudyScheduleModule && window.StudyScheduleModule.open();
      });
    }
  }

  /* ─────────────────────────────────────────
     الاستماع الحي لمجموعة studySchedule
     ▸ listener واحد بس في أي وقت، مربوط بـ Auth lifecycle الموجود
       بالفعل في المشروع (نفس Firebase App الافتراضي — بدون إنشاء
       أي نظام Auth جديد)، عشان الإيقاف عند Logout يحصل فورًا قبل
       ما Firestore يحاول يتحقق من صلاحيات قديمة.
  ───────────────────────────────────────── */
  var _wTries = 0;

  // ✅ إيقاف/تنظيف كامل للـlistener الحالي: onSnapshot + الـtimer
  //    المرتبط بيه + بيانات _lectures القديمة. بتترقّي _gen عشان أي
  //    retry (setTimeout) أو callback قديم لسه ماشي في الخلفية
  //    يتجاهل نفسه تلقائيًا (بند 9: تجاهل أي callback قديم بعد
  //    Logout/تغيير حساب/تغيير عالم).
  function _stopListening() {
    _gen++;
    if (_unsub) { try { _unsub(); } catch (e) {} _unsub = null; }
    if (_timer) { clearTimeout(_timer); _timer = null; }
    _lectures = [];
    _listeningWorldId = null;
    _wTries = 0;
  }

  function _startListening(myGen) {
    if (myGen !== _gen) return; // الحالة اتغيّرت قبل ما نوصل هنا — تجاهل
    if (!window.db) { setTimeout(function () { _startListening(myGen); }, 200); return; }
    // ✅ لا استماع بدون World صحيح (تفاديًا لـ where worldId == null). Owner بلا World → لا استماع ولا retry؛ غيره → إعادة محاولة محدودة لحين تحميل بيانات المستخدم.
    var _w = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
    if (!_w) {
      if (!(window.isOwner && window.isOwner()) && ++_wTries <= 50) setTimeout(function () { _startListening(myGen); }, 400);
      return;
    }
    _listeningWorldId = _w;
    import("./schedule-repository.js?v=2").then(function (mod) {
      if (myGen !== _gen) return; // جيل الحالة اتغيّر أثناء تحميل الموديول — تجاهل النتيجة
      try {
        var _worldId = _w;
        _unsub = mod.subscribeSchedule(window.db, _worldId, _authUid, function (snap) {
          if (myGen !== _gen) return; // ✅ تجاهل أي callback قديم وصل بعد Logout/تغيير حساب/عالم
          // ✅ World Isolation: نفس مصدر العالم الموحّد — activeWorldContext(). لا تنبيه من عالم آخر.
          var _worldId = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
          _lectures = [];
          snap.forEach(function (d) {
            var data = d.data();
            if (_worldId && data.worldId === _worldId) _lectures.push({ id: d.id, ...data });
          });
          _scheduleCheck();
        }, function (e) {
          if (myGen !== _gen) return;
          console.warn("[StudyScheduleReminder] snapshot error:", e && e.code);
        });
      } catch (e) { console.error("[StudyScheduleReminder] تعذّر بدء الاستماع:", e); }
    }).catch(function (e) { console.error("[StudyScheduleReminder] فشل تحميل Firestore:", e); });
  }

  // إعادة الحساب تلقائيًا لو عدّى نصف الليل والتبويب لسه مفتوح (يوم دراسي جديد)،
  // وكمان بنراقب هنا تغيّر activeWorldContext() (مثلاً الأونر بيبدّل عالم من
  // الواجهة): مفيش Event جاهز لده في المشروع، فبنتأكد كل دقيقة (زي فحص
  // تغيّر اليوم بالظبط) بدل ما نضيف مراقبة دورية منفصلة جديدة.
  function _startDayWatcher() {
    if (_dayWatcherStarted) return;
    _dayWatcherStarted = true;
    let lastDate = _todayDateStr();
    window.__tickReminder = setInterval(function () {
      if (_authUid) {
        var _w = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
        if (_w !== _listeningWorldId) { _stopListening(); _startListening(_gen); }
      }
      const d = _todayDateStr();
      if (d !== lastDate) { lastDate = d; _scheduleCheck(); }
    }, 60000);
  }

  // ✅ نقطة الربط الوحيدة مع دورة حياة الحساب: onAuthStateChanged على
  //    نفس Auth instance الافتراضي اللي index.html بيستخدمه بالفعل
  //    (getAuth() من غير تمرير app بترجع نفس الـ[DEFAULT] app — مفيش
  //    Auth جديد اتعمل). Firebase بيسمح بأكتر من مستمع على نفس الـAuth،
  //    فمفيش أي تعديل مطلوب في index.html.
  function _startAuthWatcher() {
    if (_authWatcherStarted) return;
    _authWatcherStarted = true;
    import(_FB_AUTH).then(function (mod) {
      try {
        var auth = mod.getAuth();
        mod.onAuthStateChanged(auth, function (user) {
          if (!user) {
            if (_authUid === null) return; // حدث logout مكرر — متجاهلينه (بند 8)
            _authUid = null;
            _stopListening(); // ✅ إيقاف فوري قبل ما Firestore يحاول يتحقق من صلاحيات قديمة
            return;
          }
          if (user.uid === _authUid) return; // نفس المستخدم (تكرار حدث Auth) — مفيش داعي لإعادة تشغيل
          _authUid = user.uid;
          // ✅ حساب جديد (أول تسجيل دخول أو تبديل حساب بدون Reload):
          //    أوقف القديم (وامسح _lectures القديمة) وابدأ واحد جديد بس
          _stopListening();
          _startListening(_gen);
          _startDayWatcher();
        });
      } catch (e) { console.error("[StudyScheduleReminder] تعذّر بدء مراقبة Auth:", e); }
    }).catch(function (e) { console.error("[StudyScheduleReminder] فشل تحميل Firebase Auth:", e); });
  }

  _startAuthWatcher();
})();
try{window.addEventListener('bliss-logout',function(){clearInterval(window.__tickReminder);clearInterval(window.__tickBubble)})}catch(e){}
