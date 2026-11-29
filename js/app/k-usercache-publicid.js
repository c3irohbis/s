/* split from js/app-main.js (block K_usercache_publicid) — verbatim code; cross-module state writes go through __set_* helpers */
import { collection, doc, getCountFromServer, getDoc, documentId, getDocs, limit, orderBy, query, startAfter, Timestamp, updateDoc, where } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { OWNER_UID, db } from "./a-init-config.js";
/* ══════════════════════════════════════════
   USER CACHE — TTL + Batch
   _userCache:     uid → { data, ts }
   _allUsersCache: full users array (5-min TTL)
   _userFetchQ:    pending batch-fetch promises
══════════════════════════════════════════ */
const CACHE_TTL_MS = 5 * 60 * 1000;  // 5 دقائق
let _userCache     = {};
Object.defineProperty(window, '_userCache', { get: () => _userCache, configurable: true }); // ← bridge: محتاجها js/chat-core.js (appendChatMsg قراءة فقط)
let _allUsersCache = null;
let _allUsersCacheTs = 0;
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


// Share the complete world result without broadening a failed scoped query.
// Pagination/substring search is a separate migration, not a silent result cap.
let _worldUsersCache = null, _worldUsersCacheTs = 0, _worldUsersCacheW = null;
let _worldUsersCacheUid = null, _worldUsersPending = null;

/* ══════════════════════════════════════════
   MEMBERS CACHE — أعضاء العالم على الجهاز (IndexedDB)
   ▸ المفتاح [حساب، عالم، معرّف]: حسابان/عالمان لا يمتزجان.
   ▸ فتح/إغلاق التطبيق = 0 قراءات (يُعرض المخزَّن). مرّة كل 10 دقائق كحد
     أقصى يُسأل السيرفر سؤالًا واحدًا: عدّ أعضاء العالم (قراءة واحدة).
   ▸ نفس العدد = لا شيء آخر. زاد العدد = يُقرأ الجدد فقط (createdAt بعد
     آخر مخزَّن، يحتاج فهرس worldId+createdAt؛ بدونه أو لو لم يتطابق
     العدد = إعادة قراءة كاملة للعالم مرة). نقص العدد = إعادة قراءة.
   ▸ تعديل اسم/صورة عضو لا يظهر بالعدّ: يتحدّث بفتح بروفايله أو بإعادة
     كاملة أسبوعيًا. (عضوان بدّلا مكانيهما بنفس العدد: نفس الأسبوع.)
   ▸ IndexedDB غير متاحة أو فشلت = المسار الكامل القديم بدون كاش.
══════════════════════════════════════════ */
const MEMBERS_DB = "bliss-members-cache", MEMBERS_STORE = "members", MEMBERS_META = "\u0000meta";
const MEMBERS_PROBE_MS = 10 * 60 * 1000, MEMBERS_FULL_MS = 7 * 24 * 60 * 60 * 1000;
function _mTsPair(v) { const ms = v.toMillis?.() ?? v.getTime?.() ?? 0; const s = typeof v.seconds === "number" ? v.seconds : Math.floor(ms / 1000); const n = typeof v.nanoseconds === "number" ? v.nanoseconds : (ms - s * 1000) * 1e6; return [s, n]; }
function _mSer(v) { if (v && typeof v.toMillis === "function") return { __ts: _mTsPair(v) }; if (Array.isArray(v)) return v.map(_mSer); if (v && typeof v === "object") { const o = {}; for (const k in v) o[k] = _mSer(v[k]); return o; } return v; }
function _mDeser(v) {
  if (v && typeof v === "object" && Array.isArray(v.__ts) && Object.keys(v).length === 1) { const ms = v.__ts[0] * 1000 + Math.floor(v.__ts[1] / 1e6); return { seconds: v.__ts[0], nanoseconds: v.__ts[1], toMillis: () => ms, toDate: () => new Date(ms) }; }
  if (Array.isArray(v)) return v.map(_mDeser);
  if (v && typeof v === "object") { const o = {}; for (const k in v) o[k] = _mDeser(v[k]); return o; }
  return v;
}
function _mReq(req) { return new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); }); }
function _mIdb() { return typeof indexedDB !== "undefined" && indexedDB ? indexedDB : null; }
async function _mOpen() {
  const idb = _mIdb(); if (!idb) return null;
  const req = idb.open(MEMBERS_DB, 1);
  req.onupgradeneeded = () => { req.result.createObjectStore(MEMBERS_STORE, { keyPath: ["account", "world", "id"] }); };
  return await _mReq(req);
}
const _mRange = (a, w) => IDBKeyRange.bound([a, w], [a, w, []]);
async function _mLoad(account, world) {
  let mdb = null;
  try {
    mdb = await _mOpen(); if (!mdb) return null;
    const store = mdb.transaction(MEMBERS_STORE, "readonly").objectStore(MEMBERS_STORE);
    const rows = await new Promise((res, rej) => { const out = []; const r = store.openCursor(_mRange(account, world), "next"); r.onerror = () => rej(r.error); r.onsuccess = () => { const c = r.result; if (!c) return res(out); out.push(c.value); c.continue(); }; });
    const meta = rows.find(r => r.id === MEMBERS_META)?.meta;
    if (!meta) return null;
    return { meta, users: rows.filter(r => r.id !== MEMBERS_META).map(r => ({ id: r.id, uid: r.id, ...(_mDeser(r.data) || {}) })) };
  } catch (e) { return null; } finally { try { mdb?.close(); } catch (e2) {} }
}
/* users: مصفوفة المستخدمين الكاملة المراد حفظها. replace=true: امسح غيرهم. */
async function _mSave(account, world, users, meta, replace) {
  let mdb = null;
  try {
    mdb = await _mOpen(); if (!mdb) return false;
    const tx = mdb.transaction(MEMBERS_STORE, "readwrite");
    const store = tx.objectStore(MEMBERS_STORE);
    const writeAll = () => {
      for (const u of users) {
        const data = { ...u }; delete data.id; delete data.uid;
        if (!window.isOwner?.()) delete data.email; // لا نخزّن إيميلات الأعضاء على جهاز غير المالك
        store.put({ account, world, id: u.id, data: _mSer(data) });
      }
      store.put({ account, world, id: MEMBERS_META, meta });
    };
    /* لا await قبل أول put: المعاملة تبقى نشطة، والكتابة تتم داخل نفس دورة أحداث IndexedDB */
    if (replace) {
      const r = store.openCursor(_mRange(account, world), "next");
      r.onsuccess = () => { const c = r.result; if (!c) return writeAll(); c.delete(); c.continue(); };
    } else writeAll();
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
    return true;
  } catch (e) { return false; } finally { try { mdb?.close(); } catch (e2) {} }
}
function _mNewest(users, prev) {
  let best = prev || null;
  for (const u of users) {
    const c = u.createdAt; if (!c || typeof c.toMillis !== "function") continue;
    const p = _mTsPair(c), id = String(u.id);
    if (!best || p[0] > best[0] || (p[0] === best[0] && (p[1] > best[1] || (p[1] === best[1] && id > best[2])))) best = [p[0], p[1], id];
  }
  return best;
}
async function _mFullRead(w) {
  const [ws, os] = await Promise.all([
    w ? getDocs(query(collection(db, "users"), where("worldId", "==", w))) : null,
    getDoc(doc(db, "users", OWNER_UID))
  ]);
  const seen = new Set(), list = [];
  [...(ws ? ws.docs : []), ...(os.exists() ? [os] : [])].forEach(d => {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    list.push({ id: d.id, uid: d.id, ...d.data() });
  });
  const wl = ws ? ws.docs.map(d => d.id) : [];
  return { list, count: wl.length, worldIds: new Set(wl) };
}
/* يرجع { list, cached } — cached=true لو لم تُقرأ أي بيانات أعضاء من فايربيز */
async function _loadMembers(uid, w, current) {
  const stored = w ? await _mLoad(uid, w) : null;
  const now = Date.now();
  if (stored && now - stored.meta.checkedAt < MEMBERS_PROBE_MS && now - stored.meta.fullAt < MEMBERS_FULL_MS) return stored.users;
  const full = async () => {
    let r;
    try { r = await _mFullRead(w); }
    catch (e) { if (stored && current()) { console.warn("[members] full refresh failed, using device copy:", e?.code || e); return stored.users; } throw e; }
    if (!current()) throw new Error("Directory context changed");
    /* المؤشر من أعضاء العالم فقط: createdAt المالك (خارج العالم) لا يدخل فيه */
    if (w) await _mSave(uid, w, r.list, { count: r.count, newest: _mNewest(r.list.filter(u => r.worldIds.has(u.id)), null), checkedAt: Date.now(), fullAt: Date.now() }, true);
    return r.list;
  };
  if (!stored || now - stored.meta.fullAt >= MEMBERS_FULL_MS) return full();
  let count;
  try { count = (await getCountFromServer(query(collection(db, "users"), where("worldId", "==", w)))).data().count; }
  catch (e) { console.warn("[members] probe failed, using device copy:", e?.code || e); return stored.users; }
  if (!current()) throw new Error("Directory context changed");
  const meta = stored.meta;
  if (count === meta.count) { await _mSave(uid, w, [], { ...meta, checkedAt: Date.now() }, false); return stored.users; }
  if (count > meta.count) {
    try {
      const q = meta.newest
        ? query(collection(db, "users"), where("worldId", "==", w), orderBy("createdAt"), orderBy(documentId()), startAfter(new Timestamp(meta.newest[0], meta.newest[1]), meta.newest[2]))
        : null;
      if (q) {
        const snap = await getDocs(q);
        if (!current()) throw new Error("Directory context changed");
        const added = snap.docs.map(d => ({ id: d.id, uid: d.id, ...d.data() })).filter(u => !stored.users.some(x => x.id === u.id));
        if (added.length === count - meta.count) {
          const merged = [...stored.users, ...added];
          await _mSave(uid, w, added, { count, newest: _mNewest(added, meta.newest), checkedAt: Date.now(), fullAt: meta.fullAt }, false);
          return merged;
        }
      }
    } catch (e) { if (/context changed/.test(e?.message || "")) throw e; /* فهرس ناقص أو غيره: إعادة كاملة آمنة */ }
  }
  return full();
}
async function _getWorldUsers() {
  const w = window.activeWorldContext?.() || null;
  const uid = window.currentUser?.uid || null;
  if (!uid) throw new Error("Directory requires a signed-in account");
  const current = () => window.currentUser?.uid === uid && (window.activeWorldContext?.() || null) === w;
  if (_worldUsersCache && _worldUsersCacheUid === uid && _worldUsersCacheW === w && Date.now() - _worldUsersCacheTs < MEMBERS_PROBE_MS) return _worldUsersCache;
  if (_worldUsersPending?.uid === uid && _worldUsersPending.w === w) return _worldUsersPending.promise;
  const pending = { uid, w, promise: null };
  pending.promise = (async () => {
    const list = await _loadMembers(uid, w, current);
    if (!current()) throw new Error("Directory context changed");
    list.forEach(u => { _userCache[u.id] = { data: u, ts: Date.now() }; });
    _worldUsersCache = list; _worldUsersCacheW = w; _worldUsersCacheUid = uid; _worldUsersCacheTs = Date.now();
    return list;
  })().finally(() => { if (_worldUsersPending === pending) _worldUsersPending = null; });
  _worldUsersPending = pending;
  return pending.promise;
}
window._getWorldUsers = _getWorldUsers;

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
    await updateDoc(doc(db, "users", uid), { publicId: newId });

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
export function __set__allUsersCache(v){ _allUsersCache = v; return v; }
export function __set__worldUsersCache(v){ _worldUsersCache = v; return v; }
export { CACHE_TTL_MS, _allUsersCache, _ensurePublicId, _generatePublicId, _getUser, _getWorldUsers, _userCache, _worldUsersCache };
