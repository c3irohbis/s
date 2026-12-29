/* ══════════════════════════════════════════
   js/quick-notifications.js — نظام الإخطار السريع
   ══════════════════════════════════════════
   نظام مستقل بالكامل عن نظام الأخبار (news):
     • مجموعة Firestore: quickNotifications/{id}
         World-scoped:  { title, body, mascotImage, createdAt, active, worldId }
         Global (جديد): { title, body, mascotImage, createdAt, active, audience: "global" }
         قديم (قبل هذا التعديل، بلا worldId وبلا audience): يبقى Global كما كان،
         لكنه لم يعد يصل عبر الاستماع الحي الجديد (انظر تقرير التنفيذ — Firestore
         لا يمكنها استعلام "حقل غير موجود" بدون Migration؛ القراءة المباشرة بالـID
         لا تزال تعمل له عبر الـRule فقط).
     • حالة كل مستخدم: users/{uid}/quickNotificationStates/{id}
         { dismissed: true }  ← لو موجودة، مايتعرضش تاني خالص
         (عدم وجود المستند = لسه معلّق/"ذكرني" = لازم يتعرض)

   السلوك:
     - Online: onSnapshot (استماعان منفصلان: World + Global) بيمسك أي إخطار
       جديد فورًا وهو المستخدم فاتح الموقع، ومقيّد فعليًا على مستوى الـQuery
       نفسه (where) بحيث لا يصل مستند عالم آخر إطلاقًا من Firestore.
     - "ذكرني": يقفل النافذة بس من غير ما يسجل حاجة → هيظهر تاني المرة الجاية
     - "إخفاء": يسجل dismissed:true → مايتعرضش تاني أبدًا

   ✅ تكلفة القراءة (بدون أي getDoc لكل إخطار):
     - الإخفاء نهائي، فمعرفات الإخطارات المخفية بتتحفظ على الجهاز لكل مستخدم
       (localStorage: qnHidden:<uid>) — أي إخطار متخفي معروف = صفر قراءة.
     - أي إخطار لسه مش معروف بيتجمع مع اللي زيه في الـsnapshot الواحد، ونسأل
       عنه استعلام واحد: getDocs على quickNotificationStates بشرط
       where(documentId(), "in", ids) — أقصى 30 في الاستعلام.
     - أي إخطار اتفحص في الجلسة (ظاهر أو مخفي) مش بيتسأل عنه تاني، حتى لو
       الـsnapshot بعت "modified" لنفس المستند.
     - المستمعان نفسيهما ما بقاشا يقرآن آخر 10 إخطارات في كل فتح: كل مستمع
       بيبدأ من آخر إخطار اتقرأ فعلًا على الجهاز (localStorage:
       qnSeen:<uid>:global | qnSeen:<uid>:world:<worldId>) بشرط
       where("createdAt", ">", آخر قراءة). مفيش جديد = صفر مستندات = صفر
       قراءة، مع بقاء التسليم الفوري لأي إخطار جديد يوصل والمستخدم فاتح.
     - «ذكرني»/الإغلاق بيحفظ الإخطار على الجهاز (qnRemind:<uid>) ويعيد عرضه
       في الفتح اللي بعده بدون أي قراءة — نفس السلوك القديم بالظبط.
   ══════════════════════════════════════════ */
import {
  collection, query, where, orderBy, limit, onSnapshot,
  doc, getDocs, setDoc, addDoc, serverTimestamp, documentId
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

(function () {
  "use strict";

  // صورة بريق ثابتة لكل الإخطارات — مش بتتغيّر من إخطار للتاني، عشان
  // الشكل يفضل موحّد دايمًا (نفس التصميم في كل مرة)
  var FIXED_MASCOT_IMAGE = "images/mascot/actions/bell-ring.webp";

  var BATCH_MAX = 30;                      // أقصى عدد ids في استعلام documentId() in
  var HIDDEN_KEY_PREFIX = "qnHidden:";     // مفتاح localStorage لكل مستخدم على حدة
  var HIDDEN_CAP = 500;                    // سقف الحفظ المحلي للمخفيات
  var SEEN_KEY_PREFIX = "qnSeen:";         // qnSeen:<uid>:global | qnSeen:<uid>:world:<worldId>
  var REMIND_KEY_PREFIX = "qnRemind:";     // قائمة «ذكرني» المحفوظة على الجهاز لكل مستخدم
  var REMIND_CAP = 50;                     // سقف المحفوظ من «ذكرني»
  var SEEN_SKEW_CAP_MS = 24 * 60 * 60 * 1000; // فرق ساعة مسموح قبل ما نتجاهل القيمة المحفوظة

  var _queue = [];        // إخطارات لسه منتظرة تتعرض للمستخدم الحالي
  var _showing = false;   // فيه نافذة معروضة دلوقتي؟
  var _seenIds = {};      // منع تكرار نفس الإخطار في نفس الجلسة
  var _checkedIds = {};   // إخطارات اتفحصت حالتها في الجلسة دي (ظاهرة أو مخفية) — صفر قراءة تانية
  var _inFlight = {};     // إخطارات استعلامها شغال دلوقتي — ما تتطلبش مرتين لو جه snapshot تاني في نفس اللحظة
  var _hidden = null;     // { id: 1 } مخفيات المستخدم الحالي (من الجهاز)
  var _hiddenUid = null;  // المستخدم اللي _hidden بتاعه محمّل
  var _toCheck = [];      // ids منتظرة دفعة فحص واحدة
  var _toCheckDocs = {};  // id → docSnap (للاسم والنص بعد الفحص)
  var _flushScheduled = false;
  var _unsubWorld  = null; // اشتراك onSnapshot الخاص بإخطارات عالم المستخدم فقط
  var _unsubGlobal = null; // اشتراك onSnapshot الخاص بالإخطارات العامة (audience=="global") فقط
  var _reminders = null;   // قائمة «ذكرني» للمستخدم الحالي (من الجهاز)
  var _remindUid = null;   // المستخدم اللي _reminders بتاعته محمّلة
  var _listening   = false; // true بين qnStartListening وqnStopListening — يمنع أي محاولة بدء بعد إيقاف صريح
  var _worldRetryTries = 0; // عدّاد محاولات محدود لبدء استماع العالم لو currentUserWorldId() لسه null (فجوة توقيت بعد Login)

  function _qnStateRef(uid, id) {
    return doc(window.db, "users", uid, "quickNotificationStates", id);
  }

  // ────────────────────────────────────────────
  // كاش الإخفاء على الجهاز — لكل مستخدم مفتاح لوحده، فتبديل الحساب
  // على نفس الجهاز ما يورثش مخفيات حساب تاني.
  // ────────────────────────────────────────────
  function _hiddenKey(uid) { return HIDDEN_KEY_PREFIX + uid; }

  function _hiddenFor(uid) {
    if (_hidden && _hiddenUid === uid) return _hidden;
    var set = {};
    try {
      var raw = window.localStorage ? window.localStorage.getItem(_hiddenKey(uid)) : null;
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          for (var i = 0; i < arr.length; i++) {
            if (typeof arr[i] === "string") set[arr[i]] = 1;
          }
        }
      }
    } catch (e) {
      // localStorage مش متاح (وضع خاص مثلًا): نخفي بالذاكرة في الجلسة دي بس
    }
    _hidden = set;
    _hiddenUid = uid;
    return set;
  }

  function _rememberHidden(uid, id) {
    var set = _hiddenFor(uid);
    set[id] = 1;
    try {
      if (!window.localStorage) return;
      var arr = Object.keys(set);
      if (arr.length > HIDDEN_CAP) {
        arr = arr.slice(arr.length - HIDDEN_CAP);
        set = {};
        for (var i = 0; i < arr.length; i++) set[arr[i]] = 1;
        _hidden = set;
      }
      window.localStorage.setItem(_hiddenKey(uid), JSON.stringify(arr));
    } catch (e) {
      console.error("[QuickNotif] تعذّر حفظ المخفيات على الجهاز:", e);
    }
  }

  // ────────────────────────────────────────────
  // «آخر إخطار اتقرأ» على الجهاز — أساس المستمعين المحدودين زمنيًا:
  // مفيش جديد = الاستعلام ما بيرجّعش ولا مستند = صفر قراءة.
  // ────────────────────────────────────────────
  function _seenKey(uid, scope) { return SEEN_KEY_PREFIX + uid + ":" + scope; }

  function _seenFor(uid, scope) {
    if (!uid || !scope) return 0;
    try {
      var raw = window.localStorage ? window.localStorage.getItem(_seenKey(uid, scope)) : null;
      var n = raw ? parseInt(raw, 10) : 0;
      if (!isFinite(n) || n <= 0) return 0;
      // قيمة مستقبلية بعيدة = ساعة جهاز بايظة؛ نتجاهلها بدل ما نبلع إخطارات
      if (n > Date.now() + SEEN_SKEW_CAP_MS) return 0;
      return n;
    } catch (e) { return 0; }
  }

  function _rememberSeen(uid, scope, ms) {
    if (!uid || !scope || !(ms > 0)) return;
    try {
      if (!window.localStorage) return;
      if (ms > Date.now() + SEEN_SKEW_CAP_MS) ms = Date.now();
      if (ms <= _seenFor(uid, scope)) return;
      window.localStorage.setItem(_seenKey(uid, scope), String(ms));
    } catch (e) {
      console.error("[QuickNotif] تعذّر حفظ آخر قراءة على الجهاز:", e);
    }
  }

  function _createdAtMs(d) {
    var c = d && d.createdAt;
    if (!c) return 0;
    if (typeof c.toMillis === "function") return c.toMillis() || 0;
    if (typeof c.seconds === "number") return c.seconds * 1000;
    return 0;
  }

  function _userCreatedMs() {
    var _uca = window._currentUserData && window._currentUserData.createdAt;
    if (_uca && typeof _uca.toMillis === "function") return _uca.toMillis() || 0;
    var ct = window.currentUser && window.currentUser.metadata && window.currentUser.metadata.creationTime;
    return ct ? (Date.parse(ct) || 0) : 0;
  }

  // الحد الأدنى للاستعلام: آخر قراءة على الجهاز، وإلا تاريخ إنشاء الحساب
  // (نفس دلالة الفلتر القديم اللي كان بيتجاهل إخطارات ما قبل الحساب).
  function _lowerBoundMs(uid, scope) {
    var seen = _seenFor(uid, scope);
    var created = _userCreatedMs();
    return Math.max(seen, created, 0);
  }

  // ────────────────────────────────────────────
  // «ذكرني» محفوظ على الجهاز: يعيد العرض في الفتح الجاي بصفر قراءة
  // ────────────────────────────────────────────
  function _remindFor(uid) {
    if (_reminders && _remindUid === uid) return _reminders;
    var list = [];
    try {
      var raw = window.localStorage ? window.localStorage.getItem(REMIND_KEY_PREFIX + uid) : null;
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) list = arr.filter(function (x) { return x && x.id; });
      }
    } catch (e) { list = []; }
    _reminders = list;
    _remindUid = uid;
    return list;
  }

  function _saveReminders(uid, list) {
    _reminders = list;
    _remindUid = uid;
    try {
      if (window.localStorage) {
        window.localStorage.setItem(REMIND_KEY_PREFIX + uid, JSON.stringify(list.slice(-REMIND_CAP)));
      }
    } catch (e) {
      console.error("[QuickNotif] تعذّر حفظ «ذكرني» على الجهاز:", e);
    }
  }

  function _rememberRemind(uid, item) {
    if (!uid || !item || !item.id) return;
    var list = _remindFor(uid);
    for (var i = 0; i < list.length; i++) if (list[i].id === item.id) return;
    var next = list.concat([{
      id: item.id, title: item.title || "", body: item.body || "",
      mascotImage: item.mascotImage || "", createdAtMs: item.createdAtMs || 0
    }]);
    _saveReminders(uid, next);
  }

  function _forgetRemind(uid, id) {
    if (!uid || !id) return;
    var list = _remindFor(uid);
    var next = list.filter(function (x) { return x.id !== id; });
    if (next.length !== list.length) _saveReminders(uid, next);
  }

  // إعادة عرض «ذكرني» المحفوظ قبل أي مستمع: صفر قراءة، ومفيش تكرار
  function _restoreReminders(uid) {
    var list = _remindFor(uid);
    if (!list.length) return;
    var hidden = _hiddenFor(uid);
    var kept = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (hidden[r.id]) continue;         // اتخفى نهائيًا بعد ما اتحفظ
      kept.push(r);
      if (_seenIds[r.id] || _checkedIds[r.id]) continue;
      _checkedIds[r.id] = true;           // معروف على الجهاز → مش هنسأل عنه
      _enqueue({ id: r.id, title: r.title, body: r.body, mascotImage: r.mascotImage });
    }
    if (kept.length !== list.length) _saveReminders(uid, kept);
  }

  // بداية جلسة جديدة (دخول/تبديل حساب): نصفّر كل ما يخص الجلسة السابقة
  function _resetSession(uid) {
    _queue = [];
    _seenIds = {};
    _checkedIds = {};
    _inFlight = {};
    _toCheck = [];
    _toCheckDocs = {};
    _flushScheduled = false;
    _hidden = null;
    _hiddenUid = null;
    _reminders = null;
    _remindUid = null;
    _hiddenFor(uid); // تحميل مخفيات المستخدم الجديد فورًا
  }

  // ────────────────────────────────────────────
  // فحص حالة الإخفاء: دفعة واحدة لكل snapshot، بصفر getDoc
  // ────────────────────────────────────────────
  function _scheduleFlush() {
    if (_flushScheduled) return;
    _flushScheduled = true;
    Promise.resolve().then(_flushChecks);
  }

  async function _flushChecks() {
    _flushScheduled = false;
    var uid = window.currentUser && window.currentUser.uid;
    var ids = _toCheck;
    var docs = _toCheckDocs;
    _toCheck = [];
    _toCheckDocs = {};
    if (!uid || !ids.length) return;

    var known = _hiddenFor(uid);
    var ask = [];
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      if (known[id] || _checkedIds[id]) continue; // معروف على الجهاز أو اتفحص في الجلسة → صفر قراءة
      ask.push(id);
    }

    for (var s = 0; s < ask.length; s += BATCH_MAX) {
      var chunk = ask.slice(s, s + BATCH_MAX);
      chunk.forEach(function (fid) { _inFlight[fid] = true; });
      try {
        var snap = await getDocs(query(
          collection(window.db, "users", uid, "quickNotificationStates"),
          where(documentId(), "in", chunk)
        ));
        if (!(window.currentUser && window.currentUser.uid === uid)) return; // الحساب اتغير أثناء القراءة
        snap.docs.forEach(function (stateDoc) {
          var data = stateDoc.data ? stateDoc.data() : null;
          if (data && data.dismissed === true) _rememberHidden(uid, stateDoc.id);
        });
      } catch (e) {
        // في حالة الشك نعرض بدل ما نخفي بالغلط (نفس سلوك ما قبل التعديل)،
        // ونسجل إننا سألنا عشان ما نكررش نفس القراءة مع كل تعديل.
        console.error("[QuickNotif] تعذّر فحص حالة الإخفاء:", e);
      }
      chunk.forEach(function (cid) { delete _inFlight[cid]; _checkedIds[cid] = true; });
    }

    if (!(window.currentUser && window.currentUser.uid === uid)) return;
    var finalHidden = _hiddenFor(uid);
    for (var k = 0; k < ids.length; k++) {
      var nid = ids[k];
      if (finalHidden[nid]) continue;
      var docSnap = docs[nid];
      if (!docSnap) continue;
      var d = docSnap.data();
      var _ms = _createdAtMs(d);
      _enqueue({ id: nid, title: d.title, body: d.body, mascotImage: d.mascotImage, createdAtMs: _ms,
                 createdAtIso: _ms ? new Date(_ms).toISOString() : null });
    }
  }

  // لما أي شيت/مودال تاني يفتح، النافذة الكبيرة تقفل نفسها — عشان ما تبلعش اللمس.
  var _sheetWatch = null;
  function _closeForSheet() {
    var ov = document.getElementById("qnOverlay");
    if (!ov || !ov.classList.contains("show")) return;
    ov.classList.remove("show");
    _showing = false;
    try { if (typeof _showNext === "function") setTimeout(_showNext, 260); } catch (e) {}
  }
  function _watchSheets() {
    if (_sheetWatch || typeof MutationObserver === "undefined") return;
    _sheetWatch = new MutationObserver(function () {
      var ov = document.getElementById("qnOverlay");
      if (!ov || !ov.classList.contains("show")) return;
      var sel = "#study-schedule-app-root.ss-open, .ss-sheet, .np-open, .sheet.open, [role=dialog][aria-modal=true]";
      var hit = null;
      try { hit = document.querySelector(sel); } catch (e) { hit = null; }
      if (hit) _closeForSheet();
    });
    try { _sheetWatch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class","style"] }); } catch (e) {}
  }

  function _buildOverlay() {
    var existing = document.getElementById("qnOverlay");
    if (existing) return existing;
    var overlay = document.createElement("div");
    overlay.id = "qnOverlay";
    overlay.className = "qn-overlay";
    overlay.innerHTML =
      '<div class="qn-card">' +
        '<button class="qn-close-btn" id="qnCloseBtn"><i class="fa-solid fa-xmark"></i></button>' +
        '<div class="qn-mascot-slot" id="qnMascotSlot"></div>' +
        '<div class="qn-title" id="qnTitle"></div>' +
        '<div class="qn-body" id="qnBody"></div>' +
        '<div class="qn-actions">' +
          '<button class="qn-btn qn-btn-dismiss" id="qnDismissBtn"><i class="fa-solid fa-eye-slash"></i> إخفاء</button>' +
          '<button class="qn-btn qn-btn-remind" id="qnRemindBtn"><i class="fa-solid fa-bell"></i> ذكرني</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    _watchSheets();
    return overlay;
  }

  function _showNext() {
    if (_showing) return;
    var item = _queue.shift();
    if (!item) return;
    _showing = true;

    var overlay = _buildOverlay();
    document.getElementById("qnTitle").textContent = item.title || "";
    document.getElementById("qnBody").textContent = item.body || "";

    var slot = document.getElementById("qnMascotSlot");
    slot.innerHTML = "";
    var img = document.createElement("img");
    img.src = FIXED_MASCOT_IMAGE;
    img.alt = "بريق";
    slot.appendChild(img);

    requestAnimationFrame(function () { overlay.classList.add("show"); });

    function close() {
      overlay.classList.remove("show");
      _showing = false;
      setTimeout(_showNext, 260); // نعرض اللي بعده لو فيه أكتر من إخطار معلّق
    }

    // «ذكرني» و«إغلاق» = نفس السلوك: يتحفظ على الجهاز ويعود في الفتح الجاي
    // بدون أي قراءة (بدل ما كان يعتمد على إعادة قراءة آخر 10 إخطارات).
    function keepForNextOpen() {
      var uid = window.currentUser && window.currentUser.uid;
      if (uid) _rememberRemind(uid, item);
      close();
    }

    document.getElementById("qnCloseBtn").onclick = keepForNextOpen;
    document.getElementById("qnRemindBtn").onclick = keepForNextOpen;

    document.getElementById("qnDismissBtn").onclick = async function () {
      var confirmed = true;
      if (window._appConfirm) {
        // نافذة التأكيد بتظهر تحت الكارت، فبنخفي الكارت مؤقتًا لحد ما نرجع منها.
        overlay.style.display = "none";
        try {
          confirmed = await window._appConfirm(
            "إخفاء الإخطار نهائيًا",
            "لن يظهر لك هذا الإخطار مرة أخرى أبدًا. متأكد؟"
          );
        } finally {
          overlay.style.display = "";
        }
      }
      if (!confirmed) return;
      // feed mode: علّم على السيرفر الأول وبشكل مستقل — فشل Firestore مايمنعوش.
      // بنبعت نص createdAt الخام (دقة الميكرو) مش Date، لأن Date بيقطع للميلي.
      if (_feedAvailable()) {
        try {
          await window.NotificationsAPI.request("mark", {
            method: "POST",
            body: { world: (typeof window.currentUserWorldId === "function" ? window.currentUserWorldId() : null),
                    until: item.createdAtIso || (item.createdAtMs ? new Date(item.createdAtMs).toISOString() : new Date().toISOString()) }
          });
        } catch (e) { console.error("[QuickNotif] تعذّر تعليم القراءة على السيرفر:", e); }
      }
      try {
        var uid = window.currentUser && window.currentUser.uid;
        if (uid) {
          await setDoc(_qnStateRef(uid, item.id), {
            dismissed: true,
            dismissedAt: serverTimestamp()
          });
          _checkedIds[item.id] = true;
          _rememberHidden(uid, item.id);
          _forgetRemind(uid, item.id); // مخفي نهائي = مايتعرضش تاني من «ذكرني»
        }
      } catch (e) {
        console.error("[QuickNotif] تعذّر حفظ حالة الإخفاء:", e);
      }
      close();
    };
  }

  function _enqueue(item) {
    if (_seenIds[item.id]) return;
    _seenIds[item.id] = true;
    // يتخزن على الجهاز وقت وصوله (مش وقت إغلاقه): الإشعار غير المتَّخذ إجراء
    // عليه يعود في كل فتح بصفر قراءة لحد ما المستخدم يضغط «إخفاء».
    var uid = window.currentUser && window.currentUser.uid;
    if (uid) _rememberRemind(uid, item);
    _queue.push(item);
    _showNext();
  }

  function _checkNotification(docSnap) {
    var uid = window.currentUser && window.currentUser.uid;
    if (!uid) return; // لسه المستخدم مش عامل تسجيل دخول
    var d = docSnap.data();
    if (d.active === false) return;
    // ✅ Admin Isolation: إخطار قديم/عام (بلا worldId) يصل للجميع كما كان تمامًا —
    // بدون Migration ولا تعديل. إخطار مربوط بعالم يصل فقط لمستخدمي نفس العالم.
    if (d.worldId) {
      var _myWorld = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
      if (d.worldId !== _myWorld) return;
    }
    var _uca = window._currentUserData && window._currentUserData.createdAt;
    var userMs = _uca && _uca.toMillis ? _uca.toMillis()
      : (window.currentUser.metadata && window.currentUser.metadata.creationTime
          ? new Date(window.currentUser.metadata.creationTime).getTime() : 0);
    var notifMs = d.createdAt && d.createdAt.toMillis ? d.createdAt.toMillis() : 0;
    if (userMs && notifMs && notifMs < userMs) return;

    var id = docSnap.id;
    if (_seenIds[id]) return;                 // اتعرَض خلاص في الجلسة دي
    if (_checkedIds[id]) return;              // اتفحصت حالته في الجلسة دي → صفر قراءة تانية
    if (_hiddenFor(uid)[id]) { _forgetRemind(uid, id); return; } // مخفي ومعروف → صفر قراءة
    if (_toCheckDocs[id] || _inFlight[id]) return; // مستني في الدفعة الحالية أو استعلامه شغال

    _toCheck.push(id);
    _toCheckDocs[id] = docSnap;
    _scheduleFlush();
  }

  // scope = "global" أو "world:<worldId>" — بيحدد مفتاح «آخر قراءة» على الجهاز
  function _advanceSeen(scope, docSnap) {
    var uid = window.currentUser && window.currentUser.uid;
    if (!uid || !scope) return;
    var ms = _createdAtMs(docSnap.data ? docSnap.data() : null);
    if (!ms) return; // serverTimestamp لسه ماوصلش للنسخة المحلية
    _rememberSeen(uid, scope, ms);
  }

  // ── feed mode (Postgres) ──────────────────────────────────────────────
  // "unknown" قبل أول محاولة، "feed" لما ينجح، "firestore" بعد فشل/بطء = kill switch للجلسة.
  var _feedMode = "unknown";

  function _feedAvailable() {
    return !!(window.NotificationsAPI && typeof window.currentUserWorldId === "function");
  }

  // مسار الـfeed: السيرفر بيرجّع الصفوف اللي مش dismissed أصلاً، فمفيش أي getDocs هنا.
  // نفس الفلاتر المحلية بس: مستخدم موجود، مخفي على الجهاز، معروض في الجلسة.
  // كروت عندها موديول إشعارات خاص بيها (toast + شارة + صندوق) — مش محتاجة أي عرض من هنا.
  var _OWN_MODULE_CARDS = { exams: 1, lectures: 1, sections: 1, news: 1 };

  function _enqueueFeedItem(it) {
    var uid = window.currentUser && window.currentUser.uid;
    if (!uid || !it || !it.id) return;
    if (it.readAt) return; // اتقرأ من جهاز تاني — مفيش popup، والـcursor بيتقدم بره عادي
    var card = String(it.card || "");
    var id = card ? (card + ":" + it.id) : it.id;
    if (_seenIds[id]) return;
    if (_hiddenFor(uid)[id]) { _forgetRemind(uid, id); return; }
    // النافذة الكبيرة (ذكرني/إخفاء) مالهاش علاقة بأي كارت: بتيجي بس من
    // مستمع quickNotifications (زر «إخطار سريع» في لوحة الأونر).
    // كارت عنده موديول خاص: هو اللي بيعرض الرسالة العائمة ويسجل في الصندوق والشارة.
    if (_OWN_MODULE_CARDS[card]) return;
    _softFeedNotify(id, card, it);
  }

  // أي كارت تاني: رسالة عائمة صغيرة + سطر في صندوق الإشعارات، من غير النافذة الكبيرة.
  function _softFeedNotify(id, card, it) {
    _seenIds[id] = true;
    var data = { type: card, card: card, sourceId: it.itemId || null, world: it.world || null, id: it.id };
    try { if (typeof window._npAddNotif === "function") window._npAddNotif(it.title || "", it.body || "", data, null, id); } catch (e) {}
    try {
      if (typeof window.showInAppNotif === "function") {
        window.showInAppNotif(it.title || "", it.body || "", data, function () {
          try { window._npMarkRead && window._npMarkRead(id); } catch (e) {}
        }, null);
      }
    } catch (e) {}
  }

  function _attachFeed(scope, worldId) {
    var uid = window.currentUser && window.currentUser.uid;
    var seenScope = scope;
    var since = _lowerBoundMs(uid, seenScope);
    var cursor = since > 0 ? new Date(since).toISOString() : null;
    var first = true, alive = true, unsub = null;

    function fail(reason) {
      if (!alive || _feedMode === "firestore") return;
      alive = false;
      _feedMode = "firestore";
      try { if (unsub) unsub(); } catch (e) {}
      console.warn("[QuickNotif] feed غير متاح (" + reason + ") — رجوع للمستمع القديم في الجلسة دي");
      try {
        var q = _buildListenerQuery(scope, worldId);
        _unsubWorld = _attachSnapshot(q, scope);
        if (!_unsubGlobal) {
          _unsubGlobal = _attachSnapshot(_buildListenerQuery("global"), "global");
        }
      } catch (e) { console.error("[QuickNotif] فشل الرجوع للمستمع القديم:", e); }
    }

    var _diag = location.search.indexOf("qndiag=1") !== -1;
    function pump() {
      if (!alive) return;
      var slow = setTimeout(function () { fail("timeout"); }, 4000);
      if (_diag) console.log("[QNDIAG] before since=" + cursor + " seen=" + _seenFor(uid, seenScope));
      window.NotificationsAPI.request("feed", { world: worldId, since: cursor, limit: 10 })
        .then(function (data) {
          clearTimeout(slow);
          if (!alive) return;
          _feedMode = "feed";
          (data.items || []).forEach(function (it) {
            // createdAt بشكل يفهمه _createdAtMs (toMillis) عشان علامة «آخر قراءة» تتقدم صح.
            var ms = Date.parse(it.createdAt) || 0;
            var docLike = { id: it.id, data: function () {
              return { title: it.title, body: it.body, tag: it.tag, card: it.card,
                       createdAt: { toMillis: function () { return ms; } } };
            } };
            _advanceSeen(seenScope, docLike);
            _enqueueFeedItem(it);
          });
          if (data.cursor) cursor = data.cursor;
          if (_diag) console.log("[QNDIAG] after items=" + (data.items || []).length + " seen=" + _seenFor(uid, seenScope));
          if (first) {
            first = false;
            if (!_seenFor(uid, seenScope)) _rememberSeen(uid, seenScope, Date.now());
          }
        })
        .catch(function (e) { clearTimeout(slow); fail(String((e && e.message) || e)); });
    }

    pump();
    unsub = window.NotificationsAPI.subscribe(pump);
    return function () { alive = false; try { if (unsub) unsub(); } catch (e) {} };
  }

  function _buildListenerQuery(scope, worldId) {
    var uid = window.currentUser && window.currentUser.uid;
    var seenScope = (scope === "global") ? "global" : ("world:" + worldId);
    var clauses = (scope === "global")
      ? [where("audience", "==", "global")]
      : [where("worldId", "==", worldId)];
    var from = _lowerBoundMs(uid, seenScope);
    if (from > 0) clauses.push(where("createdAt", ">", new Date(from)));
    clauses.push(orderBy("createdAt", "desc"), limit(10));
    return query.apply(null, [collection(window.db, "quickNotifications")].concat(clauses));
  }

  function _attachSnapshot(q, scope) {
    var _firstSnap = true;
    return onSnapshot(q, function (snap) {
      snap.docChanges().forEach(function (change) {
        if (change.type === "added" || change.type === "modified") {
          _advanceSeen(scope, change.doc);
          _checkNotification(change.doc);
        }
      });
      // أول snapshot = القراءة الوحيدة في عمر الجهاز: بنحفظ علامة «آخر قراءة»
      // على الجهاز حتى لو الـsnapshot جه فاضي، فالفتح اللي بعده بيبقى مقيّد
      // بـ where(createdAt > العلامة) = صفر مستندات = صفر قراءة.
      if (_firstSnap) {
        _firstSnap = false;
        var _u = window.currentUser && window.currentUser.uid;
        if (_u && !_seenFor(_u, scope)) _rememberSeen(_u, scope, Date.now());
      }
    }, function (err) {
      console.error("[QuickNotif] خطأ في الاستماع:", err);
    });
  }

  // ✅ World Isolation حقيقي على مستوى Firestore: الاستعلام نفسه مقيّد بـ
  // where("worldId","==", myWorld) — لا يوجد شكل من أشكال الكود يمكن أن
  // يطلب أو يستلم مستند عالم آخر، والـRule ترفض أي محاولة مخالفة من الأساس.
  // تُنفَّذ بإعادة محاولة محدودة فقط لأن currentUserWorldId() قد يرجع null
  // لحظيًا بعد Login (قبل اكتمال تحميل window._currentUserData) — وهذا ليس
  // polling عام لبدء الوحدة (ذاك أُلغي سابقًا)، بل حارس ضيّق ضد فقدان إشعار
  // عالم صحيح بسبب هذه الفجوة الزمنية المعروفة فقط.
  function _tryAttachWorldListener() {
    if (!_listening || _unsubWorld) return;
    var worldId = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
    if (!worldId) {
      if (_worldRetryTries++ < 15) setTimeout(_tryAttachWorldListener, 400);
      return;
    }
    try {
      if (_feedMode !== "firestore" && _feedAvailable()) {
        _unsubWorld = _attachFeed("world:" + worldId, worldId);
      } else {
        var qWorld = _buildListenerQuery("world", worldId);
        _unsubWorld = _attachSnapshot(qWorld, "world:" + worldId);
      }
    } catch (e) {
      console.error("[QuickNotif] تعذّر بدء استماع العالم:", e);
    }
  }

  // ✅ Lifecycle: يمنع أكثر من listener شغال في نفس الوقت (Logout بدون
  // إيقاف صريح، أو استدعاء متكرر) — ولا يبدأ إلا لو فيه مستخدم مسجّل
  // دخول فعليًا وwindow.db متاح، حتى لا يبدأ باكر جدًا.
  function _startListening() {
    if (_listening) return; // شغّال بالفعل — لا تنشئ نسخة تانية
    if (!window.currentUser || !window.db) return;
    _listening = true;
    _worldRetryTries = 0;
    _resetSession(window.currentUser.uid); // جلسة جديدة = كاش جلسة نظيف لمستخدمها
    try { _restoreReminders(window.currentUser.uid); } catch (e) { console.error("[QuickNotif] استرجاع «ذكرني»:", e); }
    // الإخطارات العامة بقت بتيجي من نفس الـfeed (world + global في نداء واحد)،
    // فمفيش مستمع Firestore للعام إلا في وضع الرجوع.
    if (_feedMode === "firestore" || !_feedAvailable()) {
      try {
        var qGlobal = _buildListenerQuery("global");
        _unsubGlobal = _attachSnapshot(qGlobal, "global");
      } catch (e) {
        console.error("[QuickNotif] تعذّر بدء استماع Global:", e);
      }
    }
    _tryAttachWorldListener();
  }

  // ✅ يوقف كلا الاشتراكين (إن وُجدا) ويصفّر كل المراجع — يُستدعى عند
  // Logout قبل إبطال الجلسة، لمنع "Missing or insufficient permissions"
  // على listener قديم بعد تسجيل الخروج. تصفير _listening يمنع أيضًا أي
  // محاولة retry معلّقة من _tryAttachWorldListener من إنشاء اشتراك متأخر.
  function _stopListening() {
    _listening = false;
    if (typeof _unsubWorld === "function") { try { _unsubWorld(); } catch (e) {} }
    if (typeof _unsubGlobal === "function") { try { _unsubGlobal(); } catch (e) {} }
    _unsubWorld = null;
    _unsubGlobal = null;
    _checkedIds = {};
    _inFlight = {};
    _toCheck = [];
    _toCheckDocs = {};
    _flushScheduled = false;
  }

  // ✅ تُستدعى من نقطة الـAuth المركزية في index.html (onAuthStateChanged)
  // بدل الاعتماد على polling داخلي — بدء عند تسجيل الدخول، إيقاف عند الخروج.
  window.qnStartListening = _startListening;
  window.qnStopListening  = _stopListening;

  // ────────────────────────────────────────────
  // دالة النشر — بتتنادى من لوحة الأونر/الأدمن
  // ────────────────────────────────────────────
  window.qnPublish = async function (title, body, audience) {
    if (!title || !title.trim()) { window.toast && window.toast("اكتب عنوان الإخطار", "error"); return; }
    // ✅ Admin Isolation + World Isolation: كل إخطار جديد له Audience صريح
    // واحد فقط — الأونر ينشر audience:"global" (يصل للجميع فعليًا عبر
    // Firestore Rule)، والأدمن العادي يُختم إخطاره بـworldId عالمه النشط
    // فقط (لا يُسمح له بالنشر بدون عالم صالح)، ولا تُنشأ أي وثيقة بدون
    // أحد الحقلين — هذا هو ما يجعل عزل الاستماع لاحقًا مضمونًا.
    var _isOwnerNow = !!(window.isOwner && window.isOwner());
    var _payload = {
      title: title.trim(),
      body: (body || "").trim(),
      active: true,
      createdAt: serverTimestamp()
    };
    if (_isOwnerNow && audience !== "world") {
      _payload.audience = "global";
    } else {
      var _worldId = (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null;
      if (!_worldId) { window.toast && window.toast("لا يوجد عالم نشط حاليًا — لا يمكن نشر الإخطار", "error"); return; }
      _payload.worldId = _worldId;
    }
    try {
      await addDoc(collection(window.db, "quickNotifications"), _payload);
      window.toast && window.toast((_isOwnerNow && audience === "world") ? "تم نشر الإخطار للدفعة" : "تم نشر الإخطار للجميع", "success");
    } catch (e) {
      console.error("[QuickNotif] فشل النشر:", e);
      window.toast && window.toast("فشل نشر الإخطار", "error");
    }
  };
})();
