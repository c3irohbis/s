/* ══════════════════════════════════════════
   USERS CACHE — قائمة إدارة المستخدمين من الجهاز + شرط الـ15 دقيقة
   ▸ مفيش إعادة تحميل كاملة: القايمة تترسم من المخزن، والتحميل الكامل مرة واحدة بس
     (أول فتح أو لما المستخدم يطلب «تحديث كامل»).
   ▸ فتح بعد أقل من 15 دقيقة = صفر قراءات. بعد 15 دقيقة = قراءة واحدة على
     مستند meta/usersChanges؛ لو المستند لسه مش موجود (الوركر ما بيكتبهوش بعد)،
     بنكمل باستعلامين محدودين: الأعضاء الجدد (createdAt) والتغييرات (updatedAt) —
     وبرضه صفر قراءات لو مفيش جديد.
   ▸ مفيش أي مؤقت أو استطلاع: كل حاجة بتحصل عند فتح الشاشة بس.
   ▸ الحذف النهائي بيشيل العضو من المخزن على طول من غير قراءة.
══════════════════════════════════════════ */
import { collection, doc, getDoc, getDocs, limit, query, where } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { db } from "./app/a-init-config.js";

const PREFIX        = "bis.usersCache.v1:";
const LEGACY_PREFIX = "bis.usersCache.";
const CHECK_MS      = 15 * 60 * 1000;
const MARGIN_MS     = 60 * 60 * 1000;
const PROBE_LIMIT   = 50;
const MAX_USERS     = 3000;
const CHANGES_DOC   = ["meta", "usersChanges"];

const metrics = { changesDoc: 0, probeNew: 0, probeUpd: 0, fullLoads: 0, cacheHits: 0, netFetches: 0, errors: 0, checks: 0 };
try { window.__usersCacheMetrics = metrics; } catch (e) {}

let _mem = null;
const _uid  = () => window.currentUser?.uid || null;
const _key  = (uid, scope) => PREFIX + uid + ":" + (scope || "all");
const _now  = () => Date.now();
const _tsOf = v => { const t = v && v.toDate ? v.toDate() : (v instanceof Date ? v : null); return t ? t.getTime() : 0; };

function _load(uid, scope) {
  try {
    const raw = localStorage.getItem(_key(uid, scope));
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || o.v !== 1 || o.uid !== uid || o.scope !== (scope || "all") || !o.users) return null;
    return o;
  } catch (e) { return null; }
}
function _save(st) {
  try {
    if (Object.keys(st.users || {}).length > MAX_USERS) return;
    localStorage.setItem(_key(st.uid, st.scope), JSON.stringify(st));
  } catch (e) { metrics.errors++; }
}
function _purgeOthers(uid, scope) {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf(LEGACY_PREFIX) !== 0) continue;
      if (k.indexOf(PREFIX) !== 0) { drop.push(k); continue; }
      const rest = k.slice(PREFIX.length);
      const cut = rest.indexOf(":");
      const ku = cut < 0 ? rest : rest.slice(0, cut);
      const ks = cut < 0 ? "all" : rest.slice(cut + 1);
      if (ku !== uid || ks !== (scope || "all")) drop.push(k);
    }
    drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
  } catch (e) {}
}
function _store(uid, scope) {
  if (_mem && _mem.uid === uid && _mem.scope === (scope || "all")) return _mem;
  _mem = _load(uid, scope);
  return _mem;
}

function rows(scope) {
  const uid = _uid(); if (!uid) return null;
  const st = _store(uid, scope);
  return st ? Object.values(st.users) : null;
}
function has(scope) { const uid = _uid(); return !!(uid && _store(uid, scope)); }

function seed(scope, list) {
  const uid = _uid(); if (!uid || !Array.isArray(list)) return null;
  _purgeOthers(uid, scope);
  const users = {};
  list.forEach(u => { const id = u && (u.uid || u.id); if (id) users[id] = { ...u, uid: id, id }; });
  const st = {
    v: 1, uid, scope: scope || "all", users,
    lastCheckAt: _now(), createdWatermark: _now() - MARGIN_MS, updatedWatermark: _now() - MARGIN_MS, savedAt: _now()
  };
  metrics.fullLoads++;
  _mem = st; _save(st);
  return st;
}

function _upsert(st, u) {
  const id = u && (u.uid || u.id);
  if (!id) return false;
  st.users[id] = { ...(st.users[id] || {}), ...u, uid: id, id };
  return true;
}

function patch(scope, uidOfUser, fields) {
  const uid = _uid(); if (!uid) return;
  const st = _store(uid, scope); if (!st || !st.users[uidOfUser]) return;
  Object.assign(st.users[uidOfUser], fields || {});
  _mem = st; _save(st);
}
function remove(scope, uidOfUser) {
  const uid = _uid(); if (!uid) return;
  const st = _store(uid, scope); if (!st) return;
  delete st.users[uidOfUser];
  _mem = st; _save(st);
}

function counts(scope) {
  const list = rows(scope);
  if (!list) return null;
  let admins = 0, banned = 0, users = 0;
  list.forEach(u => {
    if (u.role === "admin") admins++;
    if (u.role === "user") users++;
    if (u.isBanned === true) banned++;
  });
  return [list.length, admins, banned, users];
}

async function check(scope) {
  const uid = _uid(); if (!uid) return { reads: 0, changed: false, reason: "no-user" };
  const st = _store(uid, scope);
  if (!st) return { reads: 0, changed: false, reason: "no-store" };
  const since = st.lastCheckAt || 0;
  if (_now() - since < CHECK_MS) { metrics.cacheHits++; return { reads: 0, changed: false, skipped: true }; }
  metrics.checks++;
  let changed = false, reads = 0, docExists = false;
  try {
    const snap = await getDoc(doc(db, CHANGES_DOC[0], CHANGES_DOC[1]));
    reads++; metrics.changesDoc++;
    if (snap.exists()) {
      docExists = true;
      const data = snap.data() || {};
      const at = _tsOf(data.updatedAt);
      if (at && at > since && data.users && typeof data.users === "object") {
        Object.keys(data.users).forEach(id => { if (_upsert(st, { ...(data.users[id] || {}), uid: id, id })) changed = true; });
      }
    }
  } catch (e) { metrics.errors++; }
  if (!docExists) {
    try {
      const nSnap = await getDocs(query(collection(db, "users"), where("createdAt", ">", new Date(st.createdWatermark || since)), limit(PROBE_LIMIT)));
      metrics.probeNew += nSnap.size; reads += nSnap.size;
      let newest = st.createdWatermark || since;
      nSnap.docs.forEach(d => { const x = d.data() || {}; const ms = _tsOf(x.createdAt); if (ms > newest) newest = ms; if (_upsert(st, { ...x, uid: d.id, id: d.id })) changed = true; });
      st.createdWatermark = nSnap.size ? newest : _now() - MARGIN_MS;
    } catch (e) { metrics.errors++; }
    try {
      const uSnap = await getDocs(query(collection(db, "users"), where("updatedAt", ">", new Date(st.updatedWatermark || since)), limit(PROBE_LIMIT)));
      metrics.probeUpd += uSnap.size; reads += uSnap.size;
      let newest = st.updatedWatermark || since;
      uSnap.docs.forEach(d => { const x = d.data() || {}; const ms = _tsOf(x.updatedAt); if (ms > newest) newest = ms; if (_upsert(st, { ...x, uid: d.id, id: d.id })) changed = true; });
      st.updatedWatermark = uSnap.size ? newest : _now() - MARGIN_MS;
    } catch (e) { metrics.errors++; }
  }
  st.lastCheckAt = _now();
  _mem = st; _save(st);
  return { reads, changed, docExists };
}

function purge(uid) {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf(LEGACY_PREFIX) !== 0) continue;
      if (!uid || k.indexOf(PREFIX + uid + ":") !== 0) drop.push(k);
    }
    drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
    if (!uid) _mem = null;
  } catch (e) {}
}

const UsersCache = { rows, has, seed, patch, remove, counts, check, purge, metrics, CHECK_MS };
try { window.UsersCache = UsersCache; } catch (e) {}
export { UsersCache, rows, has, seed, patch, remove, counts, check, purge };
