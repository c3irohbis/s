/* ══════════════════════════════════════════
   js/notif-permission.js — نظام إذن الإشعارات (FCM)
   ══════════════════════════════════════════
   منقول بالكامل من index.html لملف منفصل. مسؤول عن:
   - طلب صلاحية الإشعارات مرة واحدة بس للأبد، بنافذة من تصميم
     التطبيق (window._appConfirm) بدل نافذة المتصفح الأصلية اللي
     مش بتوصل صح لنظام أندرويد جوه تطبيق TWA.
   - التحويل المباشر لصفحة إذن الإشعارات جوه إعدادات التطبيق
     لما المستخدم يوافق، بدل ما يدور عليها بنفسه.
   - إكمال تسجيل التوكن تلقائيًا وبهدوء لما المستخدم يرجع للتطبيق
     بعد ما يفعّل الإذن من الإعدادات (من غير أي نافذة إضافية).
   - عرض إشعار Foreground لما التطبيق يكون مفتوح فعلاً وقت وصول رسالة.

   الاستخدام من index.html:
     import { initFCM, showForegroundNotif, fcmSupported } from "./js/notif-permission.js";
     ...
     initFCM(user.uid, { app, db, getCurrentChatId: () => _currentChatId });
══════════════════════════════════════════ */

import { doc, getDoc, setDoc, serverTimestamp } from "/s/release/eea2cfa00dfc96a4dbf367f0dcf32bf710e5427569e88574d049b846df2edc13/js/firestore-safe.js?v=prefs-1";

const FCM_VAPID       = "BJ5GxVU8iTTXGDTCYXAq6og5luBQhgids-35u-R53gpO4LgEjo1NPHWl0rTpcDvJegD7ZIOMLxWA2teAlglt-Ng";
const ANDROID_PACKAGE = "com.bariq.app";

let _fcmMessaging       = null;
let _fcmPermAsked       = localStorage.getItem("_fcmPermAsked") || "default";
let _fcmSwReg           = null;
let _fcmModRef          = null;
let _fcmUidPending      = null;
let _fcmDb              = null;
let _getCurrentChatIdRef = null;
let _fcmOnMessageBound   = false;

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

// ── إشعار وقت ما التطبيق يكون مفتوح فعلاً (foreground) ──
export function showForegroundNotif(title, body, data) {
  if (!fcmSupported()) return;
  if (window.Notification && window.Notification.permission === "granted") {
    try {
      const n = new window.Notification(title, {
        body, icon: new URL("images/app-icon.png", document.baseURI).href, dir: "rtl", lang: "ar",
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
    await fetch('https://bliss-gateway.cairohbis.workers.dev/v1/push/diag', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      signal: AbortSignal.timeout(4000),
      body: JSON.stringify({ stage: String(stage || ''), message: String(message || '').slice(0, 200) }) });
  } catch (_) {}
}
async function _registerFcmToken(uid, fcmMod, swReg) {
  try {
    const token = await fcmMod.getToken(_fcmMessaging, { vapidKey: FCM_VAPID, serviceWorkerRegistration: swReg });
    if (!token) return;
    const tokRef = doc(_fcmDb, "users", uid, "private", "fcmToken");
    const snap   = await getDoc(tokRef);
    const saved  = snap.exists() ? snap.data().token : null;
    if (saved !== token) await setDoc(tokRef, { token, updatedAt: serverTimestamp() }).catch(() => {});
    // التسجيل عند البوابة بيتم كل مرة (upsert عندها) — عشان لو الجهاز مسجل قبل كده في Firestore
    // يفضل السيرفر عارف التوكن برضه.
    try {
      const idTok = await window.currentUser.getIdToken();
      await fetch('https://bliss-gateway.cairohbis.workers.dev/v1/push/register', { method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + idTok },
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({ token: token, platform: 'web' }) });
      _pushDiag('registered', '');
    } catch (e) { _pushDiag('register-failed', (e && e.message) || 'unknown'); }
    if (!_fcmOnMessageBound) {
      _fcmOnMessageBound = true;
      fcmMod.onMessage(_fcmMessaging, (payload) => {
        const data = payload.data || {};
        if (data.type === "design") {
          /* تصميم جديد: بيتطبق من الحمولة نفسها (صفر قراءات) من غير إشعار ظاهر. */
          try { window.__blissDesignPush && window.__blissDesignPush(data); } catch (e) {}
          return;
        }
        if (data.senderUid && data.senderUid === window.currentUser?.uid) return;
        const curChat = _getCurrentChatIdRef ? _getCurrentChatIdRef() : null;
        if (data.chatType === "private" && data.senderUid === curChat) return;
        showForegroundNotif(data.title || "نظام الجامعة", data.body || "", data);
      });
    }
  } catch (e) { _pushDiag('init-error', (e && (e.code || e.message)) || 'unknown'); }
}

/**
 * initFCM(uid, { app, db, getCurrentChatId })
 * - app:              الـ Firebase app instance (initializeApp)
 * - db:               الـ Firestore instance
 * - getCurrentChatId: دالة (اختيارية) بترجع آي دي الشات المفتوح حاليًا
 */
export async function initFCM(uid, { app, db, getCurrentChatId } = {}) {
  await _pushDiag('init', 'uid=' + String(uid || 'none'));
  if (!uid) { await _pushDiag('init', 'no-uid'); return; }
  if (!fcmSupported()) { await _pushDiag('no-support', ''); return; }
  _fcmDb = db;
  _getCurrentChatIdRef = getCurrentChatId || null;
  window.__fcmPermFlowBusy = true;
  try {
    const _swBase = (function () {
      const p = location.pathname;
      const lastSlash = p.lastIndexOf("/");
      return lastSlash > 0 ? p.slice(0, lastSlash + 1) : "/";
    })();
    const _swPath = _swBase + "firebase-messaging-sw.js";
    const swReg  = await navigator.serviceWorker.register(_swPath, { scope: _swBase });
    const fcmMod = await import("https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging.js");
    _fcmMessaging  = fcmMod.getMessaging(app);
    _fcmSwReg      = swReg;
    _fcmModRef     = fcmMod;
    _fcmUidPending = uid;

    // ── لو الإذن ممنوح فعلاً (سواء من قبل أو دلوقتي) — نكمل تسجيل
    //    التوكن على طول من غير ما نزعج المستخدم بأي نافذة ──
    if (_fcmPermAsked === "granted" || (window.Notification && window.Notification.permission === "granted")) {
      _fcmPermAsked = "granted";
      localStorage.setItem("_fcmPermAsked", "granted");
      await _registerFcmToken(uid, fcmMod, swReg);
      return;
    }

    // ── اتسأل قبل كده ورفض صراحةً من نافذة الإذن نفسها — مانسألش تاني نهائيًا.
    //    (حالة "redirected" القديمة مش نهائية: كانت توقف المسار هنا من غير
    //    ما يتحقق الإذن فعليًا أبدًا، فبنسيبها تكمل تحت وتاخد فرصة حقيقية) ──
    if (_fcmPermAsked === "denied") return;

    // ── أول مرة بس: نافذة توضيحية بتصميم التطبيق (مش نافذة المتصفح
    //    الأصلية اللي مش بتوصل صح لنظام أندرويد جوه تطبيق TWA)، ولو
    //    وافق نستدعي إذن الإشعارات الحقيقي (Notification.requestPermission)
    //    أولاً — ده اللي فعليًا بيغيّر Notification.permission، والتحويل
    //    لإعدادات أندرويد كان ناقصها من الأساس ──
    if (_fcmPermAsked !== "redirected") {
      const agreed = await window._appConfirm(
        "تفعيل الإشعارات",
        "عشان توصلك الرسائل والتنبيهات الجديدة أول بأول، لازم تفعّل إذن الإشعارات. دوس \"تأكيد\" عشان تفعّله."
      );
      if (!agreed) return;
    }

    const permission = await Notification.requestPermission();
    if (permission === "granted") {
      _fcmPermAsked = "granted";
      localStorage.setItem("_fcmPermAsked", "granted");
      await _registerFcmToken(uid, fcmMod, swReg);
      return;
    }
    if (permission === "denied") {
      _fcmPermAsked = "denied";
      localStorage.setItem("_fcmPermAsked", "denied");
      return;
    }

    // ── لسه "default" (المستخدم قفل نافذة الإذن من غير اختيار) — نفس
    //    التحويل الاحتياطي القديم لإعدادات التطبيق كخطوة إضافية ──
    _fcmPermAsked = "redirected";
    localStorage.setItem("_fcmPermAsked", "redirected");
    window.location.href =
      `intent:#Intent;action=android.settings.APP_NOTIFICATION_SETTINGS;S.android.provider.extra.APP_PACKAGE=${ANDROID_PACKAGE};end`;
  } catch (e) { /* silently ignore unsupported or SW-missing environments */ }
  finally { window.__fcmPermFlowBusy = false; }
}

// ── لما المستخدم يرجع للتطبيق (بعد ما يفتح إعدادات أندرويد مثلاً) نتأكد
//    هل بقى الإذن ممنوح فعليًا، ولو أيوه نكمل تسجيل التوكن بهدوء من غير
//    ما نظهر أي نافذة تانية خالص ──
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (_fcmPermAsked === "granted") return;
  if (!window.Notification || window.Notification.permission !== "granted") return;
  _fcmPermAsked = "granted";
  localStorage.setItem("_fcmPermAsked", "granted");
  if (_fcmUidPending && _fcmModRef && _fcmSwReg) {
    _registerFcmToken(_fcmUidPending, _fcmModRef, _fcmSwReg);
  }
});
