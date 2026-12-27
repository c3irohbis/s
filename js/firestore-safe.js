/* ══════════════════════════════════════════
   js/firestore-safe.js — طبقة قراءة آمنة للعمل بدون إنترنت
   ══════════════════════════════════════════
   المشكلة: getDoc / getDocs الأصليين من Firebase بيحاولوا يوصلوا
   للسيرفر أولاً، ولو الجهاز أوفلاين (خصوصاً وقت فتح التطبيق من جديد
   وهو مقفول عليه فعلاً/TWA) بيفشلوا برسالة خطأ بدل ما يرجعوا فورًا
   للنسخة المخزّنة محليًا في الكاش (IndexedDB) — رغم إن الكاش
   (persistentLocalCache) مفعّل ومتوفر فيه البيانات فعلاً.
   النتيجة: محتوى بيختفي/يبقى غير مستقر وقت انقطاع النت.

   الحل: هذا الملف بيعيد تصدير (re-export) كل حاجة من firebase-firestore
   زي ما هي بالظبط، ما عدا getDoc و getDocs اللي بيستبدلهم بنسخة "آمنة":
   تحاول من السيرفر، ولو فشلت بترجع تلقائيًا للكاش المحلي بدل ما توقف.

   الاستخدام: بدّل مصدر الاستيراد من رابط فايربيز المباشر لهذا الملف —
   باقي الكود (doc/collection/query/...) هيفضل شغال زي ما هو بدون
   أي تعديل تاني.
══════════════════════════════════════════ */

export * from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

import {
  getDoc as _rawGetDoc,
  getDocs as _rawGetDocs,
  getDocFromCache,
  getDocsFromCache,
  addDoc as _rawAddDoc,
  setDoc as _rawSetDoc,
  updateDoc as _rawUpdateDoc,
  deleteDoc as _rawDeleteDoc,
  writeBatch as _rawWriteBatch,
  runTransaction as _rawRunTransaction,
  onSnapshot as _rawOnSnapshot,
  getCountFromServer as _rawGetCount,
  doc as _doc
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// Only this non-security preference document is shared. All permission,
// maintenance, role, consent and query reads keep their authoritative behavior.
const _prefsReads = new Map();
const _prefsTTL = 30000;
let _prefsAccount = null;

/* عدّاد تشخيصي بسيط (ذاكرة فقط، بدون أي قراءة/كتابة على Firestore) — بيسمح
   بقياس عدد القراءات الفعلية في الفحص الحقيقي بدل التقدير. */
const _audit = globalThis.__blissReadAudit || (globalThis.__blissReadAudit = {
  prefsServer: 0, prefsMemory: 0, prefsDisk: 0, prefsWrites: 0, designServer: 0
});
/* عدّادات القياس الموسّعة — حقول إضافية على نفس الكائن فقط، بدون تغيير أي قيمة قديمة.
   الغرض: قياس Firestore على الجهاز (نداءات، مستندات مقروءة، مستمعات، لقطات، كتابات)
   كبُعد منفصل عن طلبات البوابة وكاش الجهاز. لا سلوك جديد، عدّ فقط. */
if (!_audit.fs) _audit.fs = { getDoc: 0, getDocs: 0, getCount: 0, listeners: 0, snapshots: 0, docsRead: 0, writes: 0 };

/* ── كاش الجهاز لإعدادات المستخدم ──────────────────────────────
   كل getDoc لـ users/{uid}/settings/appPrefs = قراءة. عشان الفتح العادي
   يبقى صفر قراءات، بنحفظ آخر نسخة جاية من السيرفر في localStorage
   ونستخدمها طول ما عمرها أقل من _prefsDiskTTL. أي كتابة من المستخدم
   نفسه بتمسح/تحدّث الكاش فورًا، فالتغيير بيظهر على طول. */
const PREFS_DISK_KEY = "_appPrefsCache";
const PREFS_DISK_TTL = 10 * 60 * 1000;
function _prefsUidFromPath(path) {
  const m = /^users\/([^/]+)\/settings\/appPrefs$/.exec(path || "");
  return m ? m[1] : null;
}
function _diskRead(uid) {
  try {
    const raw = localStorage.getItem(PREFS_DISK_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || o.uid !== uid || !o.data || typeof o.at !== "number") return null;
    if (Date.now() - o.at >= PREFS_DISK_TTL) return null;
    return o.data;
  } catch (e) { return null; }
}
function _diskWrite(uid, data) {
  try { localStorage.setItem(PREFS_DISK_KEY, JSON.stringify({ uid, at: Date.now(), data })); } catch (e) {}
}
function _diskPatch(uid, patch, merge) {
  try {
    const raw = localStorage.getItem(PREFS_DISK_KEY);
    const o = raw ? JSON.parse(raw) : null;
    if (!o || o.uid !== uid || !o.data) return;
    o.data = merge ? Object.assign({}, o.data, patch) : Object.assign({}, patch);
    o.at = Date.now();
    localStorage.setItem(PREFS_DISK_KEY, JSON.stringify(o));
  } catch (e) {}
}
function _diskDrop() {
  try { localStorage.removeItem(PREFS_DISK_KEY); } catch (e) {}
}
/* حذف المستند: نمسح النسخة المحلية فقط لو هي نفس الحساب، عشان ما نمسحش
   كاش حساب تاني محفوظ على نفس الجهاز. */
function _diskDropFor(uid) {
  try {
    const raw = localStorage.getItem(PREFS_DISK_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    if (!o || o.uid !== uid) return;
    localStorage.removeItem(PREFS_DISK_KEY);
  } catch (e) {}
}
/* الكتابة المحلية للكاش آمنة فقط لو كل الحقول قيم بسيطة. أي FieldValue
   (serverTimestamp/increment/deleteField/arrayUnion) أو مسار منقّط أو خريطة
   متداخلة معناها إن الدمج السطحي ممكن يختلف عن دلالات Firestore — في الحالة
   دي بنبطل الكاش بدل ما نخزّن نسخة مش مؤكدة، وأول فتح بعدها بيعمل قراءة واحدة. */
function _patchIsExact(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const keys = Object.keys(data);
  if (!keys.length) return false;
  return keys.every(function (k) {
    if (k.indexOf(".") !== -1) return false;
    const v = data[k];
    return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  });
}
function _prefsKey(ref) {
  const uid = globalThis.currentUser?.uid || null;
  if (uid !== _prefsAccount) { _prefsReads.clear(); _prefsAccount = uid; }
  return uid && ref?.path === `users/${uid}/settings/appPrefs` ? ref.path : null;
}
async function _readDocWithOfflineFallback(ref) {
  try { return await _rawGetDoc(ref); }
  catch (e) {
    try { return await getDocFromCache(ref); }
    catch (_e2) { throw e; }
  }
}
export async function getDoc(ref) {
  _audit.fs.getDoc++;
  const key = _prefsKey(ref);
  if (!key) {
    const snap = await _readDocWithOfflineFallback(ref);
    try { _audit.fs.docsRead += (snap && snap.exists && snap.exists()) ? 1 : 0; } catch (_) {}
    return snap;
  }
  const existing = _prefsReads.get(key);
  if (existing && existing.db === ref.firestore &&
      (existing.pending || Date.now()-existing.at < _prefsTTL)) { _audit.prefsMemory++; return existing.promise; }
  _audit.prefsServer++;
  const entry = { db: ref.firestore, pending: true, at: 0, promise: null };
  entry.promise = _readDocWithOfflineFallback(ref).then(snapshot => {
    // Offline snapshots may be incomplete/stale. Share that attempt while it is
    // in flight, but do not mark it as a fresh server preference document.
    if (_prefsReads.get(key) !== entry) return snapshot;
    if (snapshot.metadata?.fromCache) _prefsReads.delete(key);
    else { entry.pending = false; entry.at = Date.now(); }
    return snapshot;
  },error => { if (_prefsReads.get(key) === entry) _prefsReads.delete(key); throw error; });
  _prefsReads.set(key,entry);
  return entry.promise;
}

/* القارئ الموحّد لإعدادات المستخدم: كاش الجهاز أولاً (صفر قراءات)،
   وبعده قراءة واحدة مشتركة من السيرفر (نفس dedup الـ getDoc فوق).
   بيرجّع بيانات المستند أو null لو المستند مش موجود. */
export async function getAppPrefs(uid) {
  const u = uid || globalThis.currentUser?.uid;
  if (!u) return null;
  const cached = _diskRead(u);
  if (cached) { _audit.prefsDisk++; return cached; }
  const snap = await getDoc(_doc(globalThis.db, "users", u, "settings", "appPrefs"));
  if (!snap || !snap.exists()) return null;
  const data = snap.data() || null;
  if (data && snap.metadata && snap.metadata.fromCache === false) _diskWrite(u, data);
  return data;
}

export async function getDocs(q) {
  _audit.fs.getDocs++;
  let snap;
  try {
    snap = await _rawGetDocs(q);
  } catch (e) {
    try {
      snap = await getDocsFromCache(q);
    } catch (_e2) {
      throw e;
    }
  }
  try { _audit.fs.docsRead += (snap && typeof snap.size === "number") ? snap.size : 0; } catch (_) {}
  return snap;
}

/* عدّاد استعلامات العدّ فقط — الاستعلام نفسه ما بيتغيّرش */
export async function getCountFromServer(q) {
  _audit.fs.getCount++;
  return _rawGetCount(q);
}

/* غلاف مستمع: يعدّ المستمع المفتوح واللقطات والمستندات المسلَّمة.
   نفس المعاملات ونفس دالة الرد ونفس قيمة الإلغاء — العدّ فقط. */
export function onSnapshot(...args) {
  _audit.fs.listeners++;
  const i = args.findIndex(a => typeof a === "function");
  if (i >= 0) {
    const orig = args[i];
    args[i] = function (snap) {
      try {
        _audit.fs.snapshots++;
        if (snap && typeof snap.size === "number") _audit.fs.docsRead += snap.size;
      } catch (_) {}
      return orig.apply(this, arguments);
    };
  }
  return _rawOnSnapshot.apply(null, args);
}

/* ══════════════════════════════════════════
   بوابة شارات المنتدى (forum-badges.js): بعد أي كتابة ناجحة بنبلّغ window.__forumGate
   بالمسار فقط، وهو اللي يقرر لو المجموعة مسجّلة كارت منتدى ويكتب البصمة في forumMeta.
   الأغلفة دي ما بتغيّر أي سلوك: نفس المعاملات ونفس القيمة المرجوعة، وأي خطأ في التبليغ
   بيتبلع (الكتابة الأصلية ما بتتأثرش أبدًا).
══════════════════════════════════════════ */
function _gate(op, ref, data, opts) {
  const preferenceKey = _prefsKey(ref);
  if (preferenceKey) {
    _prefsReads.delete(preferenceKey);
    const uid = _prefsUidFromPath(preferenceKey);
    if (uid && op === "delete") {
      /* المستند اتحذف من السيرفر: أي نسخة محلية بقت قديمة، فبنمسحها. */
      _audit.prefsWrites++;
      _diskDropFor(uid);
    } else if (uid && (op === "set" || op === "update")) {
      _audit.prefsWrites++;
      /* updateDoc تحديث جزئي بطبيعته، فدمجه لازم يكون دمج مش استبدال.
         setDoc مع mergeFields دمج جزئي بأسماء حقول مختارة — مش بنحاكيه، فبنبطل الكاش. */
      const shouldMerge = op === "update" || !!(opts && opts.merge);
      if (opts && Array.isArray(opts.mergeFields)) _diskDrop();
      else if (_patchIsExact(data)) _diskPatch(uid, data, shouldMerge);
      else _diskDrop();
    }
  }
  try {
    const g = globalThis.__forumGate;
    if (g && ref && typeof ref.path === "string") g.touch(op, ref.path, data, opts);
  } catch (_e) { /* تجاهل */ }
}

function _fieldsObj(args) {
  const a = args[0];
  if (a && typeof a === "object" && !Array.isArray(a) && typeof a.isEqual !== "function") return a;
  if (typeof a === "string") return { [a]: args[1] };
  return null;
}

export async function addDoc(ref, data) {
  _audit.fs.writes++;
  const r = await _rawAddDoc(ref, data);
  _gate("add", ref, data);
  return r;
}

export async function setDoc(ref, data, opts) {
  _audit.fs.writes++;
  const r = await _rawSetDoc(ref, data, opts);
  _gate("set", ref, data, opts);
  return r;
}

export async function updateDoc(ref, ...args) {
  _audit.fs.writes++;
  const r = await _rawUpdateDoc(ref, ...args);
  _gate("update", ref, _fieldsObj(args));
  return r;
}

export async function deleteDoc(ref) {
  _audit.fs.writes++;
  const r = await _rawDeleteDoc(ref);
  _gate("delete", ref);
  return r;
}

export function writeBatch(db) {
  const b = _rawWriteBatch(db);
  const log = [];
  const w = {
    set(ref, data, opts) { b.set(ref, data, opts); log.push(["set", ref, data, opts]); return w; },
    update(ref, ...args) { b.update(ref, ...args); log.push(["update", ref, _fieldsObj(args)]); return w; },
    delete(ref) { b.delete(ref); log.push(["delete", ref]); return w; },
    async commit() {
      _audit.fs.writes++;
      const r = await b.commit();
      log.forEach((l) => _gate(l[0], l[1], l[2], l[3]));
      return r;
    }
  };
  return w;
}

export async function runTransaction(db, updateFn, options) {
  let log = [];
  const result = await _rawRunTransaction(db, (tx) => {
    log = [];
    const w = {
      get: (ref) => tx.get(ref),
      set(ref, data, opts) { tx.set(ref, data, opts); log.push(["set", ref, data, opts]); return w; },
      update(ref, ...args) { tx.update(ref, ...args); log.push(["update", ref, _fieldsObj(args)]); return w; },
      delete(ref) { tx.delete(ref); log.push(["delete", ref]); return w; }
    };
    return updateFn(w);
  }, options);
  log.forEach((l) => _gate(l[0], l[1], l[2], l[3]));
  return result;
}

/* عدّادات العميل الأخرى (طلبات البوابة + Realtime + كاش الجهاز) في ملف مستقل.
   استيراد ديناميكي: لو الملف ما اتسابش، firestore-safe بيفضل شغال زي ما هو. */
import("./data-metrics.js").catch(() => {});
