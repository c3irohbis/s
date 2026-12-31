/* ══════════════════════════════════════════
   js/notif-permission.js — نظام إذن الإشعارات (FCM)
   ══════════════════════════════════════════
   مسؤول عن:
   - كشف حالة الإذن محليًا ١٠٠٪ (Notification.permission + PushManager +
     بصمة التوكن في localStorage) — صفر قراءات وصفر طلبات.
   - شريط «فعّل الإشعارات» قابل للإخفاء، وبيتذكر الإخفاء على الجهاز.
   - لو الإذن denied: خطوات عربية قصيرة لإعدادات Chrome، ومنطلبش تاني.
   - زر «تحديث» في الإعدادات (notifRefresh) بيعيد الفحص ويطلب لو ممكن.
   - بعد ما الإذن يتفعّل: تسجيل التوكن أوتوماتيك عند البوابة، وتجديده لو
     البصمة المحلية مختلفة (توكن قديم/بايظ).
   - عرض إشعار Foreground لما التطبيق يكون مفتوح فعلًا وقت وصول رسالة.

   الاستخدام من index.html:
     import { initFCM, showForegroundNotif, fcmSupported } from "./js/notif-permission.js";
     initFCM(user.uid, { app, db, getCurrentChatId: () => _currentChatId });
   الإعدادات:
     import { notifRefresh, notifStatus } from "./js/notif-permission.js";
══════════════════════════════════════════ */

import { doc, getDoc, setDoc, serverTimestamp } from "/s/release/f7283fdf870012c4b373cbde70198036add3de43847400013f449df26cc7f8b8/js/firestore-safe.js?v=prefs-1";

const FCM_VAPID        = "BJ5GxVU8iTTXGDTCYXAq6og5luBQhgids-35u-R53gpO4LgEjo1NPHWl0rTpcDvJegD7ZIOMLxWA2teAlglt-Ng";
const ANDROID_PACKAGE  = "com.bariq.app";
const GW               = "https://bliss-gateway.cairohbis.workers.dev";
const LS_TOKEN         = "_fcmTokenPrint";     // بصمة آخر توكن مسجل على الجهاز
const LS_SNOOZE        = "_fcmPromptSnooze";   // وقت آخر إخفاء للشريط
const SNOOZE_MS        = 7 * 24 * 60 * 60 * 1000;
const LS_ASKED         = "_fcmPermAsked";

let _fcmMessaging        = null;
let _fcmSwReg            = null;
let _fcmModRef           = null;
let _fcmUidPending       = null;
let _fcmDb               = null;
let _getCurrentChatIdRef = null;
let _fcmOnMessageBound   = false;
let _bannerEl            = null;
let _fcmApp              = null;

// ── فحص دعم المتصفح الكامل ──
export function fcmSupported() {
  try {
    return (
      typeof window !== "undefined" &&
      "Notification"  in window &&
      "serviceWorker" in navigator &&
      "PushManager"   in window &&
      "indexedDB"     in window &&
      !!window.indexedDB
    );
  } catch (e) { return false; }
}

function _perm() {
  try { return (window.Notification && window.Notification.permission) || "unsupported"; }
  catch (e) { return "unsupported"; }
}

function _ls(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function _lsSet(k, v) { try { localStorage.setItem(k, String(v)); } catch (e) {} }

/* ── حالة الإذن محليًا — بدون أي قراءة أو طلب شبكة ──
   permission: granted | denied | default | unsupported
   needsAction: المستخدم لسه محتاج يتصرف (يفعّل أو يعدّل من الإعدادات)
   hasTokenPrint: الجهاز سجّل توكن قبل كده (بصمة محلية) */
export function notifStatus() {
  const supported = fcmSupported();
  const permission = supported ? _perm() : "unsupported";
  const tokenPrint = _ls(LS_TOKEN);
  return {
    supported,
    permission,
    hasTokenPrint: !!tokenPrint,
    canAsk: permission === "default",
    needsAction: supported && permission !== "granted",
    denied: permission === "denied",
    granted: permission === "granted"
  };
}

// ── إشعار وقت ما التطبيق يكون مفتوح فعلاً (foreground) ──
export function showForegroundNotif(title, body, data) {
  if (!fcmSupported()) return;
  if (_perm() === "granted") {
    try {
      const n = new window.Notification(title, {
        body, icon: "/favicon.ico", dir: "rtl", lang: "ar",
        tag: (data && data.tag) ? data.tag : "uni-" + Date.now(),
        requireInteraction: false
      });
      setTimeout(() => n.close(), 5000);
    } catch (e) {}
  }
}

// تشخيص مسار التسجيل: بيتبعت للبوابة عشان نشوف سبب فشل التوكن من غير console.
async function _pushDiag(stage, message) {
  try {
    let u = window.currentUser;
    for (let i = 0; i < 3 && !u; i++) { await new Promise(r => setTimeout(r, 800)); u = window.currentUser; }
    if (!u) return;
    const t = await u.getIdToken();
    await fetch(GW + '/v1/push/diag', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ stage: String(stage || ''), message: String(message || '').slice(0, 200) }) });
  } catch (_) {}
}

/* ── تسجيل التوكن: Firestore (زي الأصل) + البوابة (push_tokens) ──
   force=false: بيسجّل بس لو البصمة المحلية مختلفة أو مفيش بصمة.
   force=true : بيسجّل دايمًا (زر «تحديث»). */
async function _registerFcmToken(uid, fcmMod, swReg, force) {
  try {
    const token = await fcmMod.getToken(_fcmMessaging, { vapidKey: FCM_VAPID, serviceWorkerRegistration: swReg });
    if (!token) return false;
    const print = token.slice(-24);
    const known = _ls(LS_TOKEN);
    if (!force && known === print) {
      _bindOnMessage(fcmMod);
      return true;
    }
    const tokRef = doc(_fcmDb, "users", uid, "private", "fcmToken");
    const snap   = await getDoc(tokRef);
    const saved  = snap.exists() ? snap.data().token : null;
    if (saved !== token) await setDoc(tokRef, { token, updatedAt: serverTimestamp() }).catch(() => {});
    try {
      const idTok = await window.currentUser.getIdToken();
      const r = await fetch(GW + '/v1/push/register', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idTok },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ token: token, platform: 'web' }) });
      if (r.ok) { _lsSet(LS_TOKEN, print); _pushDiag('registered', force ? 'force' : 'auto'); }
      else { _pushDiag('register-failed', 'http-' + r.status); }
    } catch (e) { _pushDiag('register-failed', (e && e.message) || 'unknown'); }
    _bindOnMessage(fcmMod);
    return true;
  } catch (e) {
    _pushDiag('token-error', (e && (e.code || e.message)) || 'unknown');
    return false;
  }
}

function _bindOnMessage(fcmMod) {
  if (_fcmOnMessageBound) return;
  _fcmOnMessageBound = true;
  try {
    fcmMod.onMessage(_fcmMessaging, (payload) => {
      const data = payload.data || {};
      if (data.type === "design") {
        try { window.__blissDesignPush && window.__blissDesignPush(data); } catch (e) {}
        return;
      }
      if (data.senderUid && data.senderUid === window.currentUser?.uid) return;
      const curChat = _getCurrentChatIdRef ? _getCurrentChatIdRef() : null;
      if (data.chatType === "private" && data.senderUid === curChat) return;
      showForegroundNotif(data.title || "نظام الجامعة", data.body || "", data);
    });
  } catch (e) {}
}

/* ── تجهيز FCM (SW + messaging) بدون أي سؤال للمستخدم ── */
async function _prepare(app) {
  if (_fcmMessaging && _fcmSwReg && _fcmModRef) return true;
  try {
    const p = location.pathname;
    const lastSlash = p.lastIndexOf("/");
    const _swBase = lastSlash > 0 ? p.slice(0, lastSlash + 1) : "/";
    const swReg = await navigator.serviceWorker.register(_swBase + "firebase-messaging-sw.js", { scope: _swBase });
    const fcmMod = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js");
    _fcmMessaging = fcmMod.getMessaging(app);
    _fcmSwReg = swReg;
    _fcmModRef = fcmMod;
    return true;
  } catch (e) { _pushDiag('prepare-error', (e && (e.code || e.message)) || 'unknown'); return false; }
}

/* ── الشريط: يظهر بس لو محتاج فعل، وقابل للإخفاء، ومش بيتكرر كل فتح ── */
export function notifPrompt() {
  try {
    if (window.__fcmPermFlowBusy) return;
    const st = notifStatus();
    if (!st.needsAction) return;
    const snoozed = Number(_ls(LS_SNOOZE) || 0);
    if (snoozed && (Date.now() - snoozed) < SNOOZE_MS) return;
    if (document.getElementById("bisNotifPrompt")) return;

    const denied = st.denied;
    const el = document.createElement("div");
    el.id = "bisNotifPrompt";
    el.setAttribute("role", "region");
    el.style.cssText = [
      "position:fixed","left:10px","right:10px","bottom:calc(14px + env(safe-area-inset-bottom))",
      "z-index:8600","background:#1c1c1f","color:#f5f1e6","border:1px solid rgba(255,255,255,.14)",
      "border-radius:16px","padding:12px 14px","box-shadow:0 10px 30px rgba(0,0,0,.45)",
      "font-family:inherit","direction:rtl","display:flex","gap:10px","align-items:flex-start"
    ].join(";");
    el.innerHTML =
      '<div style="flex:1;min-width:0">' +
        '<div style="font-weight:700;font-size:14px;margin-bottom:4px">' +
          (denied ? "الإشعارات مقفولة من إعدادات المتصفح" : "فعّل الإشعارات") +
        '</div>' +
        '<div style="font-size:12.5px;line-height:1.7;opacity:.85">' +
          (denied
            ? "من Chrome: الإعدادات ← إعدادات المواقع ← الإشعارات ← اسم الموقع ← السماح. بعدها دوس «تحديث»."
            : "عشان توصلك تنبيهات الجدول والدرجات أول بأول — دوس «تفعيل» ووافق على إذن المتصفح.") +
        '</div>' +
      '</div>' +
      '<div style="display:flex;flex-direction:column;gap:6px">' +
        (denied
          ? '<button id="bisNotifDismiss" style="background:#2b2b30;color:#f5f1e6;border:0;border-radius:10px;padding:8px 12px;font:inherit;font-size:12.5px">فهمت</button>'
          : '<button id="bisNotifAsk" style="background:#c9a227;color:#1a1a1a;border:0;border-radius:10px;padding:8px 12px;font:inherit;font-weight:700;font-size:12.5px">تفعيل</button>' +
            '<button id="bisNotifDismiss" style="background:transparent;color:#cfcabb;border:0;padding:4px 8px;font:inherit;font-size:12px">لاحقًا</button>') +
      '</div>';
    document.body.appendChild(el);
    _bannerEl = el;
    const dismiss = el.querySelector("#bisNotifDismiss");
    if (dismiss) dismiss.addEventListener("click", () => { _lsSet(LS_SNOOZE, Date.now()); _closeBanner(); });
    const ask = el.querySelector("#bisNotifAsk");
    if (ask) ask.addEventListener("click", async () => {
      ask.disabled = true;
      const res = await notifRefresh();
      _closeBanner();
      if (res && res.denied) setTimeout(notifPrompt, 300);
    });
  } catch (e) {}
}

function _closeBanner() {
  try { if (_bannerEl && _bannerEl.parentNode) _bannerEl.parentNode.removeChild(_bannerEl); } catch (e) {}
  _bannerEl = null;
}

/* ── زر «تحديث» في الإعدادات: إعادة فحص + طلب لو ممكن + تسجيل/تجديد ── */
export async function notifRefresh() {
  const before = notifStatus();
  if (!before.supported) return { ok: false, reason: "unsupported", status: before };
  if (before.denied) return { ok: false, reason: "denied", status: before };
  let permission = _perm();
  if (permission === "default") {
    try { permission = await Notification.requestPermission(); } catch (e) { permission = _perm(); }
  }
  _lsSet(LS_ASKED, permission);
  if (permission === "denied") return { ok: false, reason: "denied", status: notifStatus() };
  if (permission !== "granted") return { ok: false, reason: "not-granted", status: notifStatus() };
  const app = _fcmApp || window.__firebaseApp;
  const ready = app ? await _prepare(app) : false;
  if (!ready || !_fcmUidPending) {
    // الإعدادات ممكن تتنادى قبل initFCM: نسجّل التوكن لما يبقى جاهز
    if (app && window.currentUser?.uid) _fcmUidPending = window.currentUser.uid;
    return { ok: false, reason: "not-ready", status: notifStatus() };
  }
  const ok = await _registerFcmToken(_fcmUidPending, _fcmModRef, _fcmSwReg, true);
  return { ok: !!ok, reason: ok ? "registered" : "register-failed", status: notifStatus() };
}

/**
 * initFCM(uid, { app, db, getCurrentChatId })
 * - app:              الـ Firebase app instance (initializeApp)
 * - db:               الـ Firestore instance
 * - getCurrentChatId: دالة (اختيارية) بترجع آي دي الشات المفتوح حاليًا
 *
 * سلوك جديد: مفيش نافذة إجبارية عند كل فتح. لو الإذن ممنوح → تسجيل صامت.
 * لو محتاج فعل → شريط قابل للإخفاء (notifPrompt).
 */
export async function initFCM(uid, { app, db, getCurrentChatId } = {}) {
  if (!uid) return;
  if (!fcmSupported()) return;
  _fcmDb = db;
  _fcmApp = app || null;
  _getCurrentChatIdRef = getCurrentChatId || null;
  _fcmUidPending = uid;
  window.__fcmPermFlowBusy = true;
  try {
    if (_perm() === "granted") {
      _lsSet(LS_ASKED, "granted");
      const ready = await _prepare(app);
      if (ready) await _registerFcmToken(uid, _fcmModRef, _fcmSwReg, false);
      return;
    }
    // مش ممنوح: نجهز الشريط بس، ومنطلبش إذن من غير ما المستخدم يدوس
    _lsSet(LS_ASKED, _perm());
    setTimeout(notifPrompt, 1500);
  } catch (e) { /* silently ignore unsupported or SW-missing environments */ }
  finally { window.__fcmPermFlowBusy = false; }
}

// ── لما المستخدم يرجع للتطبيق (بعد ما يفعّل الإذن من إعدادات المتصفح/أندرويد)
//    نكمل تسجيل التوكن بهدوء من غير أي نافذة ──
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (_perm() !== "granted") return;
  if (_fcmUidPending && _fcmModRef && _fcmSwReg) {
    _registerFcmToken(_fcmUidPending, _fcmModRef, _fcmSwReg, false);
    _closeBanner();
  }
});

/* ── سطر «حالة الإشعارات» + زر «تحديث» جوه تبويب الإشعارات في الإعدادات ──
   بيتركّب وقت الحاجة بس (مفيش polling): مراقب DOM على فتح الإعدادات + تغليف
   switchSettingsTab. الحالة كلها محلية. */
function _settingsStateText(st) {
  if (!st.supported) return "المتصفح ده مش بيدعم الإشعارات";
  if (st.granted) return "مفعّلة على الجهاز ده";
  if (st.denied) return "مقفولة من إعدادات المتصفح — افتح إعدادات الموقع واسمح بالإشعارات";
  return "مش مفعّلة — دوس تحديث ووافق على إذن المتصفح";
}

function _mountSettingsRow() {
  try {
    const pn = document.getElementById("spanel-notifications");
    if (!pn) return;
    let row = document.getElementById("bisNotifRefreshRow");
    if (!row) {
      row = document.createElement("div");
      row.id = "bisNotifRefreshRow";
      row.style.cssText = "display:flex;align-items:center;gap:10px;padding:10px 12px;margin:0 0 10px;border-radius:12px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.10);direction:rtl";
      row.innerHTML =
        '<div style="flex:1;min-width:0">' +
          '<div style="font-weight:700;font-size:13px">حالة الإشعارات</div>' +
          '<div id="bisNotifState" style="opacity:.8;font-size:12px;line-height:1.6"></div>' +
        '</div>' +
        '<button id="bisNotifRefreshBtn" style="background:#c9a227;color:#1a1a1a;border:0;border-radius:10px;padding:8px 14px;font:inherit;font-weight:700;font-size:12.5px">تحديث</button>';
      pn.insertBefore(row, pn.firstChild);
      row.querySelector("#bisNotifRefreshBtn").addEventListener("click", async (ev) => {
        const b = ev.currentTarget;
        b.disabled = true;
        b.textContent = "...";
        const r = await notifRefresh();
        const st = (r && r.status) || notifStatus();
        const label = document.getElementById("bisNotifState");
        if (label) label.textContent = _settingsStateText(st);
        b.disabled = false;
        b.textContent = "تحديث";
        try {
          if (r && r.ok) window.toast?.("الإشعارات مفعّلة ✓", "success");
          else if (r && r.reason === "denied") window.toast?.("الإشعارات مقفولة من إعدادات المتصفح", "error");
          else if (r && r.reason === "not-granted") window.toast?.("لسه محتاج توافق على إذن المتصفح", "info");
          else if (r && r.reason === "unsupported") window.toast?.("المتصفح مش بيدعم الإشعارات", "error");
          else window.toast?.("تعذّر تفعيل الإشعارات — جرّب تاني", "error");
        } catch (e) {}
      });
    }
    const label = document.getElementById("bisNotifState");
    if (label) {
      const txt = _settingsStateText(notifStatus());
      if (label.textContent !== txt) label.textContent = txt;
    }
  } catch (e) {}
}

function _hookSettings() {
  try {
    if (window.__bisNotifSettingsHooked) return;
    if (typeof window.switchSettingsTab !== "function") return;
    window.__bisNotifSettingsHooked = true;
    const orig = window.switchSettingsTab;
    window.switchSettingsTab = function (tab) {
      const r = orig.apply(this, arguments);
      if (tab === "notifications") setTimeout(_mountSettingsRow, 60);
      return r;
    };
  } catch (e) {}
}

/* ⚠️ حادثة 219: كان فيه MutationObserver على body كله بيراقب childList+class،
   و_mountSettingsRow بتكتب textContent → mutation جديدة → observer يشتغل تاني → حلقة
   لا نهائية تجمّد الصفحة عند فتح تبويب الإشعارات.
   الحل: مفيش observers خالص. محاولة واحدة عند load + محاولة تأجيل واحدة بس (بحد زمني). */
function _hookSettingsOnce(attempt) {
  try {
    if (window.__bisNotifSettingsHooked) return;
    if (typeof window.switchSettingsTab === "function") { _hookSettings(); return; }
  } catch (e) {}
  if (attempt >= 1) return; // محاولة واحدة إضافية كحد أقصى — مفيش إعادة لا نهائية
  setTimeout(() => _hookSettingsOnce(attempt + 1), 1500);
}
try {
  if (document.readyState === "complete") _hookSettingsOnce(0);
  else window.addEventListener("load", () => _hookSettingsOnce(0), { once: true });
} catch (e) {}

// نجيب الـ app لو حد حفظه عالميًا (اختياري، مش شرط)
try {
  if (!window.__firebaseApp && window.firebase && window.firebase.app) window.__firebaseApp = window.firebase.app();
} catch (e) {}

// ── جسر للإعدادات: حالة الإذن + التفعيل + التحديث من نافذة الإعدادات ──
try {
  window.notifStatus = notifStatus;
  window.notifPrompt = notifPrompt;
  window.notifRefresh = notifRefresh;
} catch (e) {}
