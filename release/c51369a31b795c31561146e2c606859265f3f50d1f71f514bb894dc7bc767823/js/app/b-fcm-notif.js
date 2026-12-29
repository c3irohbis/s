import { uploadMedia } from '../media-upload.js';
/* split from js/app-main.js (block B_fcm_notif) — verbatim code; cross-module state writes go through __set_* helpers */
import { addDoc, collection, doc, documentId, getDoc, getDocsFromServer, limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp, startAfter, updateDoc, where } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { fcmSupported, showForegroundNotif } from "../notif-permission.js";
import { OWNER_UID, db } from "./a-init-config.js";
import { currentUser, isAdmin, isOwner } from "./d-state-roles-email.js";
import { _currentChatId } from "./l-requests-chat-helpers-ban.js";
/* كل قراءة دليل محدودة: صفحات 300 في إشعار المحتوى */
const NOTIFY_DIRECTORY_PAGE = 300;
const NOTIFY_DIRECTORY_MAX_PAGES = 100;
async function _sendNotification(recipientUid, title, body, data) {
  if (!recipientUid || recipientUid === currentUser?.uid) return;
  try {
    // Check recipient's notif prefs before creating the doc
    const type = (() => {
      if (!data) return "default";
      if (data.chatType === "private") return "dm";
      if (data.chatType === "reply")   return "reply";
      if (data.chatType === "mention") return "mention";
      if (data.type === "news")        return "news";
      if (data.type === "lectures")    return "lectures";
      if (data.type === "exams")       return "exams";
      if (data.type === "sections")    return "sections";
      if (data.type === "admin")       return "admin";
      return "default";
    })();
    if (type !== "default") {
      try {
        const prefSnap = await getDoc(doc(db, "users", recipientUid, "settings", "notifPrefs"));
        if (prefSnap.exists() && prefSnap.data()[type] === false) return;
      } catch(e2) {}
    }
    const docRef = await addDoc(collection(db, "fcmNotifications"), {
      recipientUid, title, body,
      data: Object.assign({}, data || {}, { senderUid: currentUser?.uid || "" }),
      createdAt: serverTimestamp(), read: false,
    });
    try {
      const idToken = await currentUser.getIdToken();
      await fetch("https://YOUR-WORKER.example.workers.dev/", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${idToken}` },
        body: JSON.stringify({ docId: docRef.id }),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) { console.warn("DM push trigger failed:", e); }
  } catch(e) {}
}

/* Content notification distributor: local candidate, separate from legacy chat/call Push. */
async function _notifyAllUsers(title, body, data, context) {
  const result = { created: 0, exists: 0, skipped: 0, failed: 0, aborted: 0, unsupported: 0, directoryFailed: false };
  const senderUid = context?.senderUid;
  const worldId = context?.worldId;
  const sourceId = context?.contentId;
  const type = context?.colName;
  const safePart = v => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
  const sameActor = () => currentUser?.uid === senderUid && isAdmin() &&
    (isOwner() || window.currentUserWorldId?.() === worldId);
  if (!safePart(senderUid) || !safePart(sourceId) || !window.isValidWorldId?.(worldId) ||
      !["news", "lectures", "exams", "sections"].includes(type) || data?.type !== type || !sameActor()) {
    result.aborted = 1;
    return result;
  }
  let directory;
  try {
    /* صفحات 300: كل استعلام محدود، ولا قراءة بلا حد للعالم */
    directory = [];
    let cursor = null;
    for (let page = 0; page < NOTIFY_DIRECTORY_MAX_PAGES; page++) {
      const clauses = [where("worldId", "==", worldId), orderBy(documentId(), "asc")];
      if (cursor) clauses.push(startAfter(cursor));
      const snap = await getDocsFromServer(query(collection(db, "users"), ...clauses, limit(NOTIFY_DIRECTORY_PAGE)));
      if (snap.metadata?.fromCache) throw new Error("Content notification directory is not server-confirmed");
      snap.docs.forEach(d => directory.push(d));
      if (snap.docs.length < NOTIFY_DIRECTORY_PAGE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
  } catch (_) {
    result.directoryFailed = true;
    return result;
  }
  const recipients = new Set();
  directory.forEach(d => { if (d.data().worldId === worldId) recipients.add(d.id); });
  recipients.add(OWNER_UID);
  recipients.delete(senderUid);
  const ids = [...recipients];
  let next = 0;
  const messageTitle = String(title || "").slice(0, 200);
  const messageBody = String(body || "").slice(0, 300);
  async function worker() {
    while (next < ids.length) {
      if (!sameActor()) {
        result.aborted += ids.length - next;
        next = ids.length;
        return;
      }
      const recipientUid = ids[next++];
      if (!safePart(recipientUid)) { result.unsupported++; continue; }
      const notificationId = "content-v1~" + type + "~" + sourceId + "~" + recipientUid;
      const notificationRef = doc(db, "fcmNotifications", notificationId);
      try {
        const outcome = await runTransaction(db, async tx => {
          if (!sameActor()) throw new Error("Content notification account changed");
          const existing = await tx.get(notificationRef);
          if (existing.exists()) return "exists";
          const pref = await tx.get(doc(db, "users", recipientUid, "settings", "notifPrefs"));
          if (pref.exists()) {
            const value = pref.data()[type];
            if (value === false) return "skipped";
            if (value !== undefined && value !== true) throw new Error("Invalid content notification preference");
          }
          if (!sameActor()) throw new Error("Content notification account changed");
          tx.set(notificationRef, {
            recipientUid,
            title: messageTitle,
            body: messageBody,
            data: { type, sourceId, worldId, senderUid, tag: type + "-" + sourceId },
            createdAt: serverTimestamp(),
            read: false,
          });
          return "created";
        });
        result[outcome]++;
      } catch (_) {
        if (!sameActor()) result.aborted++;
        else result.failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, ids.length) }, () => worker()));
  return result;
}

/* ── DM notification ── */
async function _notifyPrivateMsg(peerUid, senderName, text) {
  if (window._dmExtrasIsMuted && window._dmExtrasIsMuted(peerUid)) return;
  const preview = text.length > 80 ? text.slice(0, 80) + "…" : text;
  await _sendNotification(peerUid,
    `رسالة خاصة من ${senderName}`,
    preview,
    { chatType: "private", senderUid: currentUser?.uid || "", tag: "dm_" + (currentUser?.uid || "") }
  );
}
window._notifyPrivateMsg = _notifyPrivateMsg; // ← تصدير: محتاجها js/chat-core.js (module منفصل)
window._sendNotification = _sendNotification; // ← تصدير فقط (للمكالمات: js/calls.js) — بدون تغيير المسار

/* ── Mention notification (@) — الشات العام فقط ──
   ▸ الاسم اللي بيتختار من قائمة @ بيجي معاه uid من الاختيار نفسه: صفر قراءات.
   ▸ الاسم المكتوب بالإيد بيتحل باستعلام بادئة محدود (≤٢٠ صف) ومطابقة اسم كاملة؛
     لو أكتر من مستخدم بنفس الاسم مفيش إشعار (أأمن من التخمين).
   ▸ الشات الخاص مقفول: الدالة دي بتتنادى من مسار إرسال العام بس، وفيها حارس زيادة. */
const MENTION_LOOKUP_LIMIT = 20;
const _mnNorm = s => String(s ?? "").normalize("NFKC").toLowerCase()
  .replace(/[\u064B-\u065F\u0670\u0640\u200c]/g, "")
  .replace(/[\u0623\u0625\u0622]/g, "\u0627")
  .replace(/\s+/g, " ").trim();

async function _notifyMentionsPublic(text, senderName, picked) {
  if (!text || text.indexOf("@") === -1) return;
  if (window._currentChatId !== "public") return;   // حارس: العام بس
  const preview = text.length > 80 ? text.slice(0, 80) + "…" : text;
  const normText = _mnNorm(text);
  const notified = new Set();
  const notify = async uid => {
    if (!uid || uid === currentUser?.uid || notified.has(uid)) return;
    notified.add(uid);
    await _sendNotification(uid, `${senderName} ذكرك في الشات`, preview,
      { chatType: "mention", senderUid: currentUser?.uid || "", tag: "mention_" + uid });
  };

  /* 1) اللي اتختار من القائمة: uid جاهز، صفر قراءات */
  const pickedNames = [];
  for (const p of Array.isArray(picked) ? picked : []) {
    if (!p || !p.uid || !p.name) continue;
    if (normText.indexOf(_mnNorm(p.name)) === -1) continue;   // اتشال من النص قبل الإرسال
    pickedNames.push(_mnNorm(p.name));
    await notify(p.uid);
  }

  /* 2) المكتوب بالإيد: استعلام واحد لكل كلمة بعد @، ومطابقة اسم كاملة.
     اللي اتختار من القائمة بيتخطى هنا — مفيش استعلام ولا قراءة. */
  const asked = new Set();
  let i = text.indexOf("@");
  while (i !== -1) {
    const rest = text.slice(i + 1, i + 81);
    const normRest = _mnNorm(rest);
    const word = (rest.match(/^[\p{L}\p{N}\p{M}_\u200c\u0640]+/u) || [""])[0];
    const key = _mnNorm(word);
    const alreadyPicked = pickedNames.some(n => normRest.indexOf(n) === 0);
    if (!alreadyPicked && word && key.length >= 2 && !asked.has(key) && typeof window._searchWorldUsers === "function") {
      asked.add(key);
      let list = [];
      try { list = await window._searchWorldUsers(word, { limit: MENTION_LOOKUP_LIMIT }) || []; }
      catch (e) { list = []; }
      const hits = list.filter(u => {
        const n = _mnNorm(u?.name || u?.displayName || "");
        return n.length >= 2 && normRest.indexOf(n) === 0;
      });
      const longest = hits.length
        ? hits.reduce((a, b) => (_mnNorm(b.name).length > _mnNorm(a.name).length ? b : a))
        : null;
      const same = longest ? hits.filter(u => _mnNorm(u.name) === _mnNorm(longest.name)) : [];
      if (longest && same.length === 1) await notify(longest.uid || longest.id);
    }
    i = text.indexOf("@", i + 1);
  }
}
window._notifyMentionsPublic = _notifyMentionsPublic;

/* ── Reply notification ── */
async function _notifyReply(replyData, senderName, text) {
  if (!replyData) return;
  /* Try to find the owner of the replied message */
  try {
    const colPath = chatColPath(_currentChatId);
    let targetUid = null;
    if (replyData.docId) {
      const snap = await getDoc(doc(db, colPath, replyData.docId));
      if (snap.exists()) targetUid = snap.data().uid || null;
    }
    if (!targetUid || targetUid === currentUser?.uid) return;
    const preview = text.length > 80 ? text.slice(0, 80) + "…" : text;
    await _sendNotification(targetUid,
      `${senderName} رد على رسالتك`,
      preview,
      { chatType: "reply", senderUid: currentUser?.uid || "", tag: "reply_" + targetUid }
    );
  } catch(e) {}
}
window._notifyReply = _notifyReply; // ← تصدير: محتاجها js/chat-send.js

let _fcmNotifsUnsub = null;
const _fcmShownIds = new Set();

/* IN-APP NOTIFICATION ENGINE */
const _IAN_MAX      = 4;
const _IAN_DURATION = 6000;
let   _ianUnreadCnt = 0;
const _IAN_TYPES = {
  dm:       { icon: "", accent: "#3b82f6", iconBg: "rgba(59,130,246,.18)",  iconBorder: "rgba(59,130,246,.3)" },
  reply:    { icon: "", accent: "#14b8a6", iconBg: "rgba(20,184,166,.18)",  iconBorder: "rgba(20,184,166,.3)" },
  mention:  { icon: "", accent: "#f97316", iconBg: "rgba(249,115,22,.18)",  iconBorder: "rgba(249,115,22,.3)" },
  admin:    { icon: "", accent: "#ef4444", iconBg: "rgba(239,68,68,.18)",   iconBorder: "rgba(239,68,68,.3)" },
  news:     { icon: "", accent: "#c9a96e", iconBg: "rgba(201,169,110,.18)", iconBorder: "rgba(201,169,110,.3)" },
  lectures: { icon: "", accent: "#22c55e", iconBg: "rgba(34,197,94,.18)",   iconBorder: "rgba(34,197,94,.3)" },
  exams:    { icon: "", accent: "#f59e0b", iconBg: "rgba(245,158,11,.18)",  iconBorder: "rgba(245,158,11,.3)" },
  sections: { icon: "", accent: "#8b5cf6", iconBg: "rgba(139,92,246,.18)",  iconBorder: "rgba(139,92,246,.3)" },
  default:  { icon: "", accent: "#c9a96e", iconBg: "rgba(201,169,110,.18)", iconBorder: "rgba(201,169,110,.3)" },
};
function _ianTypeFromData(data) {
  if (!data) return "default";
  if (data.chatType === "private") return "dm";
  if (data.chatType === "reply")   return "reply";
  if (data.chatType === "mention") return "mention";
  if (data.type === "news")        return "news";
  if (data.type === "lectures")    return "lectures";
  if (data.type === "exams")       return "exams";
  if (data.type === "sections")    return "sections";
  if (data.type === "admin")       return "admin";
  return "default";
}
window._ianTypeFromData = _ianTypeFromData;
function _ianNow() {
  const n = new Date();
  return n.getHours().toString().padStart(2,"0")+":"+n.getMinutes().toString().padStart(2,"0");
}
function showInAppNotif(title, body, data, onClick, origin) {
  const container = document.getElementById("inAppNotifContainer");
  if (!container) return;
  // origin = {uid, id} لإشعار Firestore: أي إجراء من المستخدم (فتح الكارت أو
  // إخفاء البانر) يشيله من نسخة الجهاز ويعلّمه مقروء؛ الاختفاء التلقائي بعد
  // 6 ثواني مش إجراء — الإشعار يفضل معلقًا ويعود في الفتح الجاي بصفر قراءة.
  const acted = () => { if (origin && origin.uid && origin.id) _fcmActed(origin.uid, origin.id); };
  const existing = container.querySelectorAll(".ian");
  if (existing.length >= _IAN_MAX) _ianDismiss(existing[0]);
  const kind = _ianTypeFromData(data);
  const cfg  = _IAN_TYPES[kind] || _IAN_TYPES.default;
  const el   = document.createElement("div");
  el.className = "ian";
  el.style.setProperty("--ian-accent",      cfg.accent);
  el.style.setProperty("--ian-icon-bg",     cfg.iconBg);
  el.style.setProperty("--ian-icon-border", cfg.iconBorder);
  el.style.setProperty("--ian-dur", (_IAN_DURATION/1000)+"s");
  const _EMO = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu;
  const _clean = s => String(s == null ? "" : s).replace(_EMO, "").replace(/\s{2,}/g, " ").trim();
  const _t = _clean(title||"إشعار").replace(/</g,"&lt;");
  const _b = _clean(body||"").replace(/</g,"&lt;");
  el.innerHTML =
    '<div class="ian-icon">'+cfg.icon+'</div>'+
    '<div class="ian-body">'+
      '<div class="ian-title">'+_t+'</div>'+
      '<div class="ian-msg">'+_b+'</div>'+
    '</div>'+
    '<span class="ian-time">'+_ianNow()+'</span>'+
    '<button class="ian-close" title="إغلاق"><i class="fa-solid fa-xmark"></i></button>'+
    '<div class="ian-progress"></div>';
  el.addEventListener("click", e => {
    if (e.target.closest(".ian-close")) { acted(); _ianDismiss(el); return; }
    acted();
    _ianDismiss(el);
    if (typeof onClick === "function") onClick(data);
  });
  el.querySelector(".ian-close").addEventListener("click", e => { e.stopPropagation(); acted(); _ianDismiss(el); });
  container.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("ian-in")));
  el._ianTimer = setTimeout(() => _ianDismiss(el), _IAN_DURATION);
  _ianUnreadCnt++;
  _ianUpdateBadge();
}
function _ianDismiss(el) {
  if (!el || el._ianDismissed) return;
  el._ianDismissed = true;
  clearTimeout(el._ianTimer);
  el.classList.remove("ian-in");
  el.classList.add("ian-out");
  setTimeout(() => el.remove(), 220);
}
function _ianUpdateBadge() {
  // Badge now handled by notification panel system (_updateProfileBadge)
}
window.showInAppNotif = showInAppNotif;
window.toggleNotifPanel = function() {
  _ianUnreadCnt = 0; _ianUpdateBadge();
  const c = document.getElementById("inAppNotifContainer");
  if (c) c.querySelectorAll(".ian").forEach(_ianDismiss);
};

function _startNotifListener(uid) {
  if (_fcmNotifsUnsub) { try { _fcmNotifsUnsub(); } catch(e){} _fcmNotifsUnsub = null; }
  if (!uid) return;
  // نسخة الجهاز: الإشعار غير المتَّخذ إجراء عليه يعاد عرضه في كل فتح من
  // النسخة المحفوظة (صفر قراءة)، ومصدره قراءة واحدة وقت وصوله فعلاً.
  _fcmPending = null; _fcmPendingUid = null;
  for (const p of _fcmPendingFor(uid)) _fcmReplay(uid, p);
  const from = _fcmSeenFor(uid);
  const clauses = [where("recipientUid", "==", uid), where("read", "==", false)];
  // أول فتح على الجهاز: من غير شرط زمني (نفس السلوك القديم، يشمل أي مستند قديم
  // بلا createdAt). بعد كده: بس ما هو أحدث من آخر إشعار وصلك لهذا الجهاز.
  if (from > 0) clauses.push(where("createdAt", ">", new Date(from)));
  clauses.push(limit(20));
  const q = query(collection(db, "fcmNotifications"), ...clauses);
  _fcmNotifsUnsub = onSnapshot(q, async (snap) => {
    for (const change of snap.docChanges()) {
      if (change.type !== "added") continue;
      const docId = change.doc.id;
      if (_fcmShownIds.has(docId)) continue;
      _fcmShownIds.add(docId);
      const d = change.doc.data(), data = d.data || {};
      const createdMs = _fcmCreatedMs(d);
      if(data.type==='news'&&(window.__BLISS_NEWS_MODE!=='firebase')){ _fcmRememberSeen(uid, createdMs); continue; }
      if (data.senderUid && data.senderUid === uid) { updateDoc(change.doc.ref, { read: true }).catch(() => {}); _fcmRememberSeen(uid, createdMs); continue; }
      if (data.chatType === "private" && _currentChatId === data.senderUid) { updateDoc(change.doc.ref, { read: true }).catch(() => {}); _fcmRememberSeen(uid, createdMs); continue; }
      const kept = _fcmAddPending(uid, {
        id: docId, title: d.title || "", body: d.body || "", data: data, createdAtMs: createdMs
      });
      // مفيش تخزين على الجهاز (وضع خاص مثلاً) → نفس السلوك القديم: يتعلّم مقروء
      // فورًا عشان ما يتقرّاش تاني، بدل ما يضيع.
      if (!kept) { updateDoc(change.doc.ref, { read: true }).catch(() => {}); }
      _fcmRememberSeen(uid, createdMs);
      _fcmShow(uid, docId, d.title, d.body, data);
      if (fcmSupported() && window.Notification && window.Notification.permission === "granted") {
        try {
          const reg = await navigator.serviceWorker.ready;
          await reg.showNotification(d.title || "نظام الجامعة", { body: d.body || "", icon: "/favicon.ico",
            badge: "/favicon.ico", dir: "rtl", lang: "ar",
            tag: (data && data.tag) ? data.tag : "uni", data: data, requireInteraction: false });
        } catch(e) { showForegroundNotif(d.title, d.body, data); }
      }
    }
  }, () => {});
}

/* ── النسخة المحفوظة على الجهاز للإشعارات غير المتَّخذ إجراء عليها ──
   وصول إشعار جديد = قراءة واحدة، ثم يتخزن ويتردد عرضه من الجهاز في كل فتح
   (صفر قراءة) لحد ما المستخدم يفتح الكارت أو يخفيه. */
const _FCM_PENDING_PREFIX = "fcmPending:";
const _FCM_SEEN_PREFIX    = "fcmSeen:";
const _FCM_PENDING_CAP    = 20;
let _fcmPending = null, _fcmPendingUid = null;

function _fcmStorage() {
  try { return window.localStorage || null; } catch (e) { return null; }
}
function _fcmPendingFor(uid) {
  if (_fcmPending && _fcmPendingUid === uid) return _fcmPending;
  let list = [];
  const ls = _fcmStorage();
  try {
    const raw = ls ? ls.getItem(_FCM_PENDING_PREFIX + uid) : null;
    if (raw) { const arr = JSON.parse(raw); if (Array.isArray(arr)) list = arr.filter(x => x && x.id); }
  } catch (e) { list = []; }
  _fcmPending = list; _fcmPendingUid = uid;
  return list;
}
function _fcmSavePending(uid, list) {
  const ls = _fcmStorage();
  if (!ls) return false;
  try {
    ls.setItem(_FCM_PENDING_PREFIX + uid, JSON.stringify(list.slice(-_FCM_PENDING_CAP)));
    _fcmPending = list.slice(-_FCM_PENDING_CAP); _fcmPendingUid = uid;
    return true;
  } catch (e) { return false; }
}
function _fcmAddPending(uid, item) {
  if (!uid || !item || !item.id) return false;
  const list = _fcmPendingFor(uid);
  if (list.some(x => x.id === item.id)) return true;
  return _fcmSavePending(uid, list.concat([item]));
}
function _fcmDropPending(uid, id) {
  if (!uid || !id) return;
  const list = _fcmPendingFor(uid);
  const next = list.filter(x => x.id !== id);
  if (next.length !== list.length) _fcmSavePending(uid, next);
}
function _fcmSeenFor(uid) {
  const ls = _fcmStorage();
  try {
    const raw = ls ? ls.getItem(_FCM_SEEN_PREFIX + uid) : null;
    const n = raw ? parseInt(raw, 10) : 0;
    if (!isFinite(n) || n <= 0) return 0;
    if (n > Date.now() + 24 * 3600 * 1000) return 0; // ساعة جهاز بايظة
    return n;
  } catch (e) { return 0; }
}
function _fcmRememberSeen(uid, ms) {
  if (!uid || !(ms > 0)) return;
  const ls = _fcmStorage();
  if (!ls) return;
  try {
    if (ms > Date.now() + 24 * 3600 * 1000) ms = Date.now();
    if (ms <= _fcmSeenFor(uid)) return;
    ls.setItem(_FCM_SEEN_PREFIX + uid, String(ms));
  } catch (e) {}
}
function _fcmCreatedMs(d) {
  const c = d && d.createdAt;
  if (!c) return 0;
  if (typeof c.toMillis === "function") return c.toMillis() || 0;
  if (typeof c.seconds === "number") return c.seconds * 1000;
  return 0;
}
/* المستخدم اتخذ إجراء: يفتح الكارت أو يخفي → يتشال من الجهاز ويتعلّم مقروء */
function _fcmActed(uid, id) {
  if (!uid || !id) return;
  _fcmDropPending(uid, id);
  try { updateDoc(doc(db, "fcmNotifications", id), { read: true }).catch(() => {}); } catch (e) {}
}
function _fcmShow(uid, id, title, body, data) {
  // الإشعار الجديد (بما فيهم غير المقروء اللي بيوصل وقت الدخول) بيدخل قائمة
  // الإشعارات والشارة فورًا من نفس النسخة اللي في اليد — صفر قراءات زيادة.
  // لازم النداء المباشر هنا: showInAppNotif في الملف ده محلي، فالـ patch اللي
  // notif-panel.js بيحطه على window.showInAppNotif مش بيوصله، وكان الإشعار
  // يظهر بانر بس ومايدخلش القائمة ولا الشارة غير في الفتح اللي بعده.
  // والبانر بيفضل يظهر مع القائمة: نفس الإشعار، سطر واحد في القائمة، وعدّاد
  // واحد. ضغط البانر = المستخدم شاف → بيتعلم مقروء في القائمة كمان.
  if (typeof window._npAddNotif === "function") {
    try { window._npAddNotif(title, body, data || {}, null, id); } catch (e) {}
  }
  showInAppNotif(title, body, data, (dat) => {
    try { window._npMarkRead?.(id); } catch (e) {}
    if (dat && dat.chatType === "private" && dat.senderUid) try { openDMChat(dat.senderUid); } catch(e2) {}
    else if (dat && dat.type === "news")     try { openForumSection("tab-news","tab-news-content"); } catch(e2) {}
    else if (dat && dat.type === "lectures") try { openForumSection("tab-lectures","tab-lectures-content"); } catch(e2) {}
    else if (dat && dat.type === "exams")    try { openForumSection("tab-exams","tab-exams-content"); } catch(e2) {}
    else if (dat && dat.type === "sections") try { openForumSection("tab-sections","tab-sections-content"); } catch(e2) {}
  }, { uid: uid, id: id });
}
function _fcmReplay(uid, item) {
  if (!item || !item.id) return;
  if (_fcmShownIds.has(item.id)) return;
  _fcmShownIds.add(item.id);
  // الفتح المتكرر يعرض الإشعارات كقائمة (مع شارة العدد) من نسخة الجهاز،
  // من غير بانر متتالي ومن غير أي قراءة من Firestore.
  if (typeof window._npAddNotif === "function") {
    window._npAddNotif(item.title, item.body, item.data || {}, null, item.id);
  } else {
    _fcmShow(uid, item.id, item.title, item.body, item.data || {});
  }
}

/* فتح قائمة الإشعارات = اتشاف: يتشال من نسخة الجهاز ويتعلّم مقروء على السيرفر
   (كتابة لكل إشعار، مفيش أي قراءة). */
window._npMarkPendingSeen = function () {
  const uid = window.currentUser && window.currentUser.uid;
  if (!uid) return;
  const list = _fcmPendingFor(uid).slice();
  if (!list.length) return;
  _fcmSavePending(uid, []);
  for (const it of list) {
    try { updateDoc(doc(db, "fcmNotifications", it.id), { read: true }).catch(() => {}); } catch (e) {}
  }
};

window._startNotifListener = _startNotifListener;
/* FCM END */

async function uploadToCloudinary(file) {
 const data=await uploadMedia(file);
 return data.secure_url;
}

export function __set__fcmNotifsUnsub(v){ _fcmNotifsUnsub = v; return v; }
export { _fcmNotifsUnsub, _notifyAllUsers, _notifyPrivateMsg, _notifyMentionsPublic, _startNotifListener, uploadToCloudinary };
