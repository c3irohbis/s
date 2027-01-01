/* ══════════════════════════════════════════
   WORLD DIRECTORY — مخزن موحد على الجهاز لقائمة أعضاء العالم
   ▸ مصدر واحد لكل مكان بيعرض الأعضاء: قائمة الأعضاء في الدردشات، منشن @، البحث عن المستخدمين.
   ▸ أول فتح: بناء المخزن بصفحات 30 (قراءة واحدة لكل عضو) + وثيقة المالك.
   ▸ بعد كده: استعلام واحد «الجديد فقط» (createdAt > آخر تحديث) — صفر قراءات لو مفيش جديد.
   ▸ البحث (@ والبحث عن المستخدمين) محلي بالكامل من المخزن: صفر قراءات.
   ▸ عزل العوالم: مفتاح مستقل لكل (حساب، عالم) + تنضيف مفاتيح الحسابات/العوالم التانية عند أي وصول.
   ▸ انقطاع النت: المخزن بيرجع آخر نسخة مع علامة stale بدل ما القائمة تفضل فاضية.
   ▸ ممنوع أي مؤقت أو استطلاع دوري: التحديث بيحصل عند فتح شاشة أو بحث فقط.
══════════════════════════════════════════ */
import { collection, doc, documentId, getDoc, getDocs, limit, orderBy, query, startAfter, where } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { OWNER_UID, db } from "./app/a-init-config.js";

const KEY_PREFIX   = "bis.worldDir.v3:";
const LEGACY_PREFIX = "bis.worldDir.";   // نسخ قديمة تتشال عند أي وصول
const PAGE_SIZE    = 30;
const MAX_PAGES    = 20;              // سقف أمان للبناء: 600 عضو
const STALE_MS     = 24 * 3600 * 1000; // إعادة بناء كاملة عند الفتح لو المخزن أقدم من كده
const PROBE_LIMIT  = 50;              // استعلام «الجديد فقط»
const PROBE_MARGIN_MS = 60 * 60 * 1000; // هامش أمان حوالين علامة وقت الفحص (فرق ساعة السيرفر/الجهاز)
const MAX_USERS    = 800;

const metrics = { pages: 0, probe: 0, owner: 0, resyncs: 0, storeHits: 0, localSearches: 0, netSearches: 0, errors: 0 };
try { window.__dirMetrics = metrics; } catch (e) {}

let _mem = null;

const _ctx  = () => ({ uid: window.currentUser?.uid || null, world: (window.activeWorldContext?.() || null) });
const _key  = (uid, world) => KEY_PREFIX + uid + ":" + (world || "-");
const _same = (uid, world) => window.currentUser?.uid === uid && (window.activeWorldContext?.() || null) === world;
const _tsOf = v => { const t = v && v.toDate ? v.toDate() : (v instanceof Date ? v : null); return t ? t.getTime() : 0; };

function _load(uid, world) {
  try {
    const raw = localStorage.getItem(_key(uid, world));
    if (!raw) return null;
    const o = JSON.parse(raw);
    if (!o || o.v !== 3 || o.uid !== uid || o.world !== world) return null;
    if (!o.users || typeof o.users !== "object") return null;
    return o;
  } catch (e) { return null; }
}
function _save(st) { try { localStorage.setItem(_key(st.uid, st.world), JSON.stringify(st)); } catch (e) { metrics.errors++; } }

/* عزل + تنضيف: أي حساب تاني يتشال، وأي عالم تاني لنفس الحساب يتشال */
function _purgeOthers(uid, world) {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf(LEGACY_PREFIX) !== 0) continue;
      if (k.indexOf(KEY_PREFIX) !== 0) { drop.push(k); continue; }   // نسخة قديمة (v2)
      const rest = k.slice(KEY_PREFIX.length);
      const cut = rest.indexOf(":");
      const ku = cut < 0 ? rest : rest.slice(0, cut);
      const kw = cut < 0 ? "" : rest.slice(cut + 1);
      if (ku !== uid) drop.push(k);
      else if (world && kw !== (world || "-")) drop.push(k);
    }
    drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
  } catch (e) {}
}

function _upsert(st, u) {
  const id = u && (u.uid || u.id);
  if (!id) return false;
  const prev = st.users[id];
  const next = { ...u, uid: id, id };
  if (prev && prev.name === next.name && prev.photo === next.photo && prev.role === next.role
      && prev.publicId === next.publicId && prev.worldId === next.worldId && prev.gender === next.gender) return false;
  st.users[id] = next;
  return true;
}

const _list = st => Object.values(st.users || {});

/* استعلام «الجديد فقط»: صفر وثائق = صفر قراءات. -1 معناها فشل شبكة.
   علامة الوقت = آخر فحص (مش تاريخ أقدم عضو)، عشان الفحص التاني ما يدفعش تمن أعضاء العوالم التانية. */
async function _probeNew(st, uid, world) {
  try {
    const sinceMs = st.probeFrom || 0;
    if (!sinceMs) return 0;
    const snap = await getDocs(query(collection(db, "users"), where("createdAt", ">", new Date(sinceMs)), limit(PROBE_LIMIT)));
    if (!_same(uid, world)) return 0;
    metrics.probe += snap.size;
    let added = 0, newest = 0;
    snap.docs.forEach(d => {
      const data = d.data() || {};
      const ms = _tsOf(data.createdAt);
      if (ms > newest) newest = ms;
      if (d.id !== OWNER_UID && data.worldId !== world) return;  // عضو عالم تاني → ما يتخزنش
      if (_upsert(st, { ...data, uid: d.id, id: d.id })) added++;
    });
    if (snap.size >= PROBE_LIMIT) st.complete = false;  // ممكن فيه أكتر → إعادة بناء عند الفتح الجاي
    st.probeFrom = newest ? Math.max(newest, sinceMs) : Date.now() - PROBE_MARGIN_MS;
    if (added) st.syncedAt = Date.now();
    return added;
  } catch (e) { metrics.errors++; return -1; }
}

/* بناء كامل: صفحات 30 + وثيقة المالك */
async function _rebuild(st, uid, world) {
  try {
    metrics.resyncs++;
    const users = {};
    let cursor = null, pages = 0, newest = 0;
    while (pages < MAX_PAGES) {
      const clauses = [where("worldId", "==", world), orderBy(documentId(), "asc")];
      if (cursor) clauses.push(startAfter(cursor));
      const snap = await getDocs(query(collection(db, "users"), ...clauses, limit(PAGE_SIZE)));
      if (!_same(uid, world)) return false;
      metrics.pages += snap.size;
      snap.docs.forEach(d => {
        const data = d.data() || {};
        const ms = _tsOf(data.createdAt);
        if (ms > newest) newest = ms;
        users[d.id] = { ...data, uid: d.id, id: d.id };
      });
      pages++;
      if (snap.docs.length < PAGE_SIZE) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
    if (OWNER_UID && !users[OWNER_UID]) {
      try {
        const o = await getDoc(doc(db, "users", OWNER_UID));
        metrics.owner += 1;
        if (o.exists()) users[OWNER_UID] = { ...o.data(), uid: OWNER_UID, id: OWNER_UID };
      } catch (e) {}
    }
    if (Object.keys(users).length > MAX_USERS) { st.complete = false; return false; }
    st.users = users;
    st.complete = pages < MAX_PAGES;
    if (newest) st.lastCreatedAt = newest;
    st.probeFrom = Date.now() - PROBE_MARGIN_MS;
    st.syncedAt = Date.now();
    return true;
  } catch (e) { metrics.errors++; return false; }
}

/* الواجهة الوحيدة: يرجّع كل أعضاء العالم من المخزن (بيحدّثه لو محتاج) */
let _ownerOnly = null;   // كاش المالك لما العالم لسه مش محدد (قراءة واحدة في الجلسة)

async function ensure() {
  const { uid, world } = _ctx();
  if (!uid) return { users: [], complete: false, reason: "no-context" };
  if (!world) {
    /* العالم لسه مش محدد (لحظات أول تحميل): زي السلوك القديم — المالك بس، وقراءة واحدة في الجلسة */
    if (!_ownerOnly) {
      try {
        const o = await getDoc(doc(db, "users", OWNER_UID));
        metrics.owner += 1;
        _ownerOnly = o.exists() ? [{ ...o.data(), uid: OWNER_UID, id: OWNER_UID }] : [];
      } catch (e) { metrics.errors++; _ownerOnly = []; }
    }
    return { users: _ownerOnly.slice(), complete: true, ownerOnly: true };
  }
  _purgeOthers(uid, world);
  let st = (_mem && _mem.uid === uid && _mem.world === world) ? _mem : _load(uid, world);
  if (!st) st = { v: 3, uid, world, users: {}, complete: false, lastCreatedAt: 0, probeFrom: 0, syncedAt: 0 };
  _mem = st;

  const fresh = st.complete && st.syncedAt && (Date.now() - st.syncedAt) < STALE_MS;
  if (fresh) {
    const added = await _probeNew(st, uid, world);
    if (added < 0) { metrics.storeHits++; return { users: _list(st), complete: true, stale: true }; }
    if (added === 0) { metrics.storeHits++; return { users: _list(st), complete: true, fromCache: true }; }
    _save(st);
    return { users: _list(st), complete: !!st.complete, added };
  }
  const ok = await _rebuild(st, uid, world);
  if (!ok) { metrics.storeHits++; return { users: _list(st), complete: !!st.complete, stale: true }; }
  _save(st);
  return { users: _list(st), complete: true, rebuilt: true };
}

/* بحث محلي: null معناها «المخزن مش كامل» → المتصل يرجع للمسار الشبكي القديم */
async function search(text, opts) {
  const { uid, world } = _ctx();
  if (!uid || !world) return null;
  const res = await ensure();
  if (!res.complete) return null;
  const limitN = Math.min(Math.max(Number(opts?.limit) || 20, 1), 50);
  const needle = String(text ?? "").trim().toLowerCase();
  const isNum = /^\d{3,6}$/.test(needle);
  metrics.localSearches++;
  const matched = (res.users || []).filter(u => {
    if (!needle) return true;
    const name = String(u.name || "").toLowerCase();
    if (name.indexOf(needle) === 0) return true;
    return isNum && String(u.publicId || "") === needle;
  });
  const rank = { owner: 0, admin: 1, user: 2 };
  matched.sort((a, b) => (rank[a.role] ?? 2) - (rank[b.role] ?? 2));
  return matched.slice(0, limitN);
}

/* نتائج جاية من الشبكة تتخزن، عشان المرة الجاية تبقى محلية */
function noteNetworkResults(list) {
  const { uid, world } = _ctx();
  if (!uid || !world || !Array.isArray(list)) return;
  let st = (_mem && _mem.uid === uid && _mem.world === world) ? _mem : _load(uid, world);
  if (!st) st = { v: 3, uid, world, users: {}, complete: false, lastCreatedAt: 0, probeFrom: 0, syncedAt: 0 };
  let changed = false;
  list.forEach(u => {
    const id = u && (u.uid || u.id);
    if (!id) return;
    if (id !== OWNER_UID && u.worldId && u.worldId !== world) return;
    if (_upsert(st, { ...u, uid: id, id })) changed = true;
  });
  _mem = st;
  if (changed) _save(st);
}

/* تنضيف يدوي: من غير uid → كل المخازن (خروج)، بـuid → يسيح بس مخازن الحساب ده */
function purge(uid) {
  try {
    const drop = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || k.indexOf(KEY_PREFIX) !== 0) continue;
      if (!uid || k.indexOf(KEY_PREFIX + uid + ":") !== 0) drop.push(k);
    }
    drop.forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
    if (!uid) _mem = null;
  } catch (e) {}
}

function invalidate() { _mem = null; }

const WorldDirectory = { ensure, search, noteNetworkResults, purge, invalidate, metrics, KEY_PREFIX };
try { window.WorldDirectory = WorldDirectory; } catch (e) {}
export { WorldDirectory, ensure, search, noteNetworkResults, purge, invalidate };
