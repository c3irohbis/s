/* split from js/app-main.js (block K_usercache_publicid) — verbatim code; cross-module state writes go through __set_* helpers */
import { collection, doc, documentId, endAt, getDoc, getDocs, limit, orderBy, query, startAfter, startAt, updateDoc, where, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { OWNER_UID, db } from "./a-init-config.js";
import { WorldDirectory } from "../world-directory.js";
/* ══════════════════════════════════════════
   USER CACHE — TTL + Batch
   _userCache:     uid → { data, ts }
   _userFetchQ:    pending batch-fetch promises
══════════════════════════════════════════ */
const CACHE_TTL_MS = 5 * 60 * 1000;  // 5 دقائق
let _userCache     = {};
Object.defineProperty(window, '_userCache', { get: () => _userCache, configurable: true }); // ← bridge: محتاجها js/chat-core.js (appendChatMsg قراءة فقط)
const _userFetchQ  = {};  // uid → Promise (لمنع التحميل المتوازي)

async function _getUser(uid) {
  const actorUid = window.currentUser?.uid || null;
  const fallback = () => ({name:"مستخدم",photo:""});
  if (!actorUid || !uid) return fallback();
  const cached = _userCache[uid];
  if (cached && (Date.now() - cached.ts < CACHE_TTL_MS)) return cached.data;
  const key = JSON.stringify([actorUid,uid]);
  if (_userFetchQ[key]) return _userFetchQ[key];
  const pending = (async () => {
    try {
      const snap = await getDoc(doc(db, "users", uid));
      if (window.currentUser?.uid !== actorUid) return fallback();
      const data = snap.exists() ? snap.data() : fallback();
      _userCache[uid] = { data, ts: Date.now() };
      return data;
    } catch(e) { return fallback(); }
    finally { delete _userFetchQ[key]; }
  })();
  _userFetchQ[key] = pending;
  return pending;
}
window._getUserProfile = _getUser;


/* ══════════════════════════════════════════
   WORLD DIRECTORY — قراءات محدودة فقط
   ▸ مفيش أي مسار بيقرأ كل مستخدمي العالم: كل استعلام له حد أقصى ثابت.
   ▸ @ والبحث في الأعضاء: استعلام بادئة الاسم (حد 20 صف) — ولو الفهرس
     المركّب users(worldId, name) لسه مش موجود على المشروع، البديل تصفّح
     صفحات 30 بحد أقصى 4 صفحات.
   ▸ قائمة الأعضاء: صفحات 30 بالترتيب (js/members-list.js).
   ▸ لا كاش كامل على الجهاز: الكاش الكامل نفسه كان الثغرة.
══════════════════════════════════════════ */
const DIRECTORY_PAGE_SIZE = 30;      // نفس حجم صفحة قائمة الأعضاء
const DIRECTORY_SEARCH_LIMIT = 20;   // أقصى صفوف في قائمة @
const SEARCH_SCAN_PAGES = 4;         // بديل محدود: 4 × 30 = 120 عضوًا كحد أقصى
let _prefixIndexMissing = false;     // فشل فهرس البادئة مرة = البديل باقي الجلسة
let _publicIdIndexMissing = false;
let _searchCacheKey = null;
const _searchCache = new Map();      // "uid|world|q|limit" → { at, list }
const _searchPending = new Map();    // نفس المفتاح → وعد جاري (منع تكرار الاستعلام)

const _directoryKey = () => JSON.stringify([window.currentUser?.uid || null, window.activeWorldContext?.() || null]);
function _directoryCurrent(uid, w) { return window.currentUser?.uid === uid && (window.activeWorldContext?.() || null) === w; }
function _isMissingIndex(e) { return e?.code === "failed-precondition" || /requires an index/i.test(e?.message || ""); }
function _isNumericId(v) { return /^\d{3,6}$/.test(v); }
function _matchesSearch(u, needle) {
  if (!needle) return true;
  if (String(u?.name || "").toLowerCase().startsWith(needle)) return true;
  return _isNumericId(needle) && String(u?.publicId || "") === needle;
}

/* بادئة الاسم داخل العالم — حد أقصى ثابت. يحتاج فهرس users(worldId ASC, name ASC). */
async function _prefixWorldUsers(text, limitN) {
  const uid = window.currentUser?.uid || null, w = window.activeWorldContext?.() || null;
  if (!uid || !w) return [];
  const t = String(text ?? "").trim();
  const clauses = [where("worldId", "==", w), orderBy("name")];
  if (t) clauses.push(startAt(t), endAt(t + "\uf8ff"));
  const snap = await getDocs(query(collection(db, "users"), ...clauses, limit(limitN)));
  if (!_directoryCurrent(uid, w)) throw new Error("Directory context changed");
  return snap.docs.map(d => ({ id: d.id, uid: d.id, ...d.data() }));
}

/* publicId مطابق تمامًا داخل العالم — حد أقصى ثابت. يحتاج فهرس users(worldId ASC, publicId ASC). */
async function _publicIdWorldUsers(id, limitN) {
  const uid = window.currentUser?.uid || null, w = window.activeWorldContext?.() || null;
  if (!uid || !w || !_isNumericId(id)) return [];
  const snap = await getDocs(query(collection(db, "users"),
    where("worldId", "==", w), where("publicId", "==", id), limit(limitN)));
  if (!_directoryCurrent(uid, w)) throw new Error("Directory context changed");
  return snap.docs.map(d => ({ id: d.id, uid: d.id, ...d.data() }));
}

/* بديل بلا فهرس: تصفّح صفحات 30 وتصفية على الجهاز — بحد أقصى SEARCH_SCAN_PAGES صفحة. */
async function _scannedWorldUsers(text, limitN) {
  const uid = window.currentUser?.uid || null, w = window.activeWorldContext?.() || null;
  if (!uid || !w) return [];
  const needle = String(text ?? "").trim().toLowerCase();
  const out = [], seen = new Set();
  let cursor = null;
  for (let page = 0; page < SEARCH_SCAN_PAGES && out.length < limitN; page++) {
    const clauses = [where("worldId", "==", w), orderBy(documentId(), "asc")];
    if (cursor) clauses.push(startAfter(cursor));
    const snap = await getDocs(query(collection(db, "users"), ...clauses, limit(DIRECTORY_PAGE_SIZE)));
    if (!_directoryCurrent(uid, w)) throw new Error("Directory context changed");
    snap.docs.forEach(d => {
      if (seen.has(d.id)) return;
      seen.add(d.id);
      const u = { id: d.id, uid: d.id, ...d.data() };
      if (_matchesSearch(u, needle)) out.push(u);
    });
    if (snap.docs.length < DIRECTORY_PAGE_SIZE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  return out.slice(0, limitN);
}

/* البحث الوحيد المستخدم في @ وفي بحث قائمة الأعضاء. لا يقرأ العالم كله أبدًا. */
async function _searchWorldUsers(text, opts) {
  const uid = window.currentUser?.uid || null, w = window.activeWorldContext?.() || null;
  if (!uid || !w) return [];
  const dk = _directoryKey();
  if (dk !== _searchCacheKey) { _searchCache.clear(); _searchCacheKey = dk; }
  const limitN = Math.min(Math.max(Number(opts?.limit) || DIRECTORY_SEARCH_LIMIT, 1), 50);
  const t = String(text ?? "").trim();
  const ck = JSON.stringify([uid, w, t, limitN]);
  const hit = _searchCache.get(ck);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.list;
  if (_searchPending.has(ck)) return _searchPending.get(ck);
  const pending = _runSearch(ck, uid, w, t, limitN);
  _searchPending.set(ck, pending);
  try { return await pending; } finally { if (_searchPending.get(ck) === pending) _searchPending.delete(ck); }
}

async function _runSearch(ck, uid, w, t, limitN) {
  let list;
  if (!_prefixIndexMissing) {
    try { list = await _prefixWorldUsers(t, limitN); }
    catch (e) {
      if (!_isMissingIndex(e)) throw e;
      _prefixIndexMissing = true;
      list = await _scannedWorldUsers(t, limitN);
    }
  } else list = await _scannedWorldUsers(t, limitN);
  if (_isNumericId(t) && !_publicIdIndexMissing && list.length < limitN) {
    try {
      const byId = await _publicIdWorldUsers(t, limitN - list.length);
      const have = new Set(list.map(u => u.id));
      list = list.concat(byId.filter(u => !have.has(u.id)));
    } catch (e) {
      if (!_isMissingIndex(e)) throw e;
      _publicIdIndexMissing = true;
    }
  }
  /* المالك بره نطاق العالم: يُضم لو طابق البحث (زي ما كان قبل كده) */
  if (OWNER_UID && !list.some(u => u.id === OWNER_UID)) {
    try {
      const owner = await _getUser(OWNER_UID);
      if (owner?.name && _matchesSearch({ ...owner, id: OWNER_UID }, t.toLowerCase())) {
        list = [{ id: OWNER_UID, uid: OWNER_UID, ...owner }, ...list];
      }
    } catch (e) {}
  }
  list = list.slice(0, limitN);
  if (_searchCache.size > 200) _searchCache.clear();
  _searchCache.set(ck, { at: Date.now(), list });
  return list;
}
const _networkSearchWorldUsers = _searchWorldUsers;

/* المسار الوحيد اللي بيسأل السيرفر عن مستخدمين. قبل ما يسأل: المخزن المحلي
   (js/world-directory.js) — لو كامل بيرد محليًا بصفر قراءات. لو مش كامل،
   الاستعلام الشبكي القديم زي ما هو، ونتايجه تتخزن للمرة الجاية. */
async function _searchDirectoryUsers(text, opts) {
  try {
    const local = await WorldDirectory.search(text, opts);
    if (local) return local;
  } catch (e) {}
  try { WorldDirectory.metrics.netSearches++; } catch (e) {}
  const list = await _networkSearchWorldUsers(text, opts);
  try { WorldDirectory.noteNetworkResults(list); } catch (e) {}
  return list;
}
window._searchWorldUsers = _searchDirectoryUsers;

/* ══════════════════════════════════════════
   _generatePublicId — إنشاء معرف عام فريد
   ✓ 6 أرقام (100000 → 999999)
   ✓ يتحقق من عدم التكرار في Firestore
   ✓ يعيد المحاولة حتى 10 مرات
══════════════════════════════════════════ */
async function _generatePublicId() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const id = String(Math.floor(100000 + Math.random() * 900000));
    try {
      const q = query(
        collection(db, "users"),
        where("publicId", "==", id),
        limit(1)
      );
      const snap = await getDocs(q);
      if (snap.empty) return id; // ← فريد ✓
    } catch(e) {
      // في حالة فشل الاستعلام، نجرب رقماً آخر
    }
  }
  // Fallback نادر جداً — يستخدم timestamp
  return String(Date.now()).slice(-6);
}

/* ══════════════════════════════════════════
   _ensurePublicId(uid)
   ↳ يتحقق من وجود publicId للمستخدم
   ↳ إذا لم يكن موجوداً → ينشئه ويحفظه في Firestore
   ↳ يُحدّث الـ cache فوراً
   ↳ يُستدعى قبل نسخ المعرف أو زيارة البروفايل
══════════════════════════════════════════ */
async function _ensurePublicId(uid) {
  if (!uid) return null;

  // تحقق من الـ cache أولاً
  const cached = _userCache[uid];
  const cachedData = cached?.data || cached;
  if (cachedData?.publicId) return cachedData.publicId;

  // اقرأ من Firestore
  try {
    const snap = await getDoc(doc(db, "users", uid));
    if (!snap.exists()) return null;
    const data = snap.data();

    // إذا موجود → حدّث الـ cache وارجعه
    if (data.publicId) {
      if (_userCache[uid]) {
        const obj = _userCache[uid]?.data || _userCache[uid];
        obj.publicId = data.publicId;
      }
      return data.publicId;
    }

    // غير موجود → أنشئ واحداً جديداً واحفظه
    const newId = await _generatePublicId();
    await updateDoc(doc(db, "users", uid), { publicId: newId, updatedAt: serverTimestamp() });

    // حدّث الـ cache
    if (_userCache[uid]) {
      const obj = _userCache[uid]?.data || _userCache[uid];
      obj.publicId = newId;
    } else {
      _userCache[uid] = { data: { ...data, publicId: newId, uid }, ts: Date.now() };
    }

    return newId;
  } catch(e) {
    console.warn("_ensurePublicId failed:", uid, e);
    return null;
  }
}
window._ensurePublicId = _ensurePublicId;

export function __set__userCache(v){ _userCache = v; return v; }
export { CACHE_TTL_MS, _ensurePublicId, _generatePublicId, _getUser, _searchWorldUsers, _userCache };
