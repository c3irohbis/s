/* ══════════════════════════════════════════════════════════════
   worker/metrics.js — سجل القياس داخل ذاكرة النسخة (بدون أي تخزين)
   ══════════════════════════════════════════════════════════════
   الغرض: قياس ستة أبعاد منفصلة، كل بُعد بوحدته، ومفيش رقم مجمّع اسمه
   "استهلاك" ومفيش نسبة توفير:
     1) طلبات الـ Worker  — لكل مسار ولكل حالة رد
     2) استدعاءات Supabase — عدد النداءات + عدد الصفوف الراجعة
     3) عمليات KV         — قراءة/كتابة لكل مفتاح
     4) كاش الحافة        — hit / miss / 304 / put
   والبُعدان الباقيان (Firestore وRealtime) بيتقاسوا على العميل لأن
   الـ Worker مش شايفهم أصلًا.

   حدود معروفة ومقصودة:
   • الأرقام لكل نسخة تنفيذ (per-isolate) وليست عالمية؛ نسختان = عدّادان.
   • لا كتابة على KV ولا قاعدة بيانات ولا أسرار — ذاكرة فقط.
   • التجميع "آخر دقيقة مكتملة" بيتم عند أول تسجيل بعد مرور 60 ثانية؛
     لو مفيش طلبات، آخر دقيقة مكتملة بتفضل زي ما هي (مش بتتصفّر).
   ══════════════════════════════════════════════════════════════ */

const WINDOW_MS = 60 * 1000;
const MAX_KEYS = 200; // سقف عدد المفاتيح في كل خريطة، حماية من التضخّم

function fresh() {
  return {
    startedAt: Date.now(),
    requests: { total: 0, byRoute: {}, byStatus: {} },
    supabase: { calls: 0, rows: 0, failures: 0, byRpc: {} },
    kv: { reads: 0, writes: 0, byKey: {} },
    cache: { hit: 0, miss: 0, notModified: 0, put: 0 },
    minute: { at: Date.now(), requests: 0, supabase: 0, kv: 0, cache: 0 },
    lastMinute: null,
  };
}

let m = fresh();

function bump(map, key) {
  if (!map || typeof key !== "string" || !key) return;
  if (Object.prototype.hasOwnProperty.call(map, key)) { map[key]++; return; }
  if (Object.keys(map).length < MAX_KEYS) map[key] = 1;
}

/* تدوير النافذة الدقيقة: بيتنادى قبل أي تسجيل */
function roll() {
  const now = Date.now();
  if (now - m.minute.at < WINDOW_MS) return;
  m.lastMinute = {
    at: m.minute.at,
    requests: m.minute.requests,
    supabase: m.minute.supabase,
    kv: m.minute.kv,
    cache: m.minute.cache,
  };
  m.minute = { at: now, requests: 0, supabase: 0, kv: 0, cache: 0 };
}

/* 1) طلبات الـ Worker: مسار + حالة */
export function recordRequest(routeKey, status) {
  roll();
  m.requests.total++;
  m.minute.requests++;
  bump(m.requests.byRoute, routeKey);
  bump(m.requests.byStatus, String(status == null ? 0 : status));
}

/* 2) Supabase: نداء + صفوف. الصفوف = طول المصفوفة، أو 1 لكائن، أو 0 */
export function recordSupabase(path, ok, data) {
  roll();
  m.supabase.calls++;
  m.minute.supabase++;
  if (!ok) m.supabase.failures++;
  let rows = 0;
  if (Array.isArray(data)) rows = data.length;
  else if (data && typeof data === "object") rows = 1;
  else if (typeof data === "string" && data.length) rows = 1;
  m.supabase.rows += rows;
  const p = String(path || "");
  const rpc = /\/rpc\/([A-Za-z0-9_]+)/.exec(p);
  const table = /^\/([A-Za-z0-9_]+)/.exec(p);
  bump(m.supabase.byRpc, rpc ? rpc[1] : (table ? table[1] : "other"));
}

/* 3) KV: قراءة أو كتابة لكل مفتاح */
export function recordKv(kind, key) {
  roll();
  if (kind === "write") { m.kv.writes++; m.minute.kv++; }
  else { m.kv.reads++; m.minute.kv++; }
  bump(m.kv.byKey, (kind === "write" ? "w:" : "r:") + String(key || "unknown"));
}

/* 4) كاش الحافة */
export function recordCache(kind) {
  roll();
  m.minute.cache++;
  if (kind === "hit") m.cache.hit++;
  else if (kind === "miss") m.cache.miss++;
  else if (kind === "notModified") m.cache.notModified++;
  else if (kind === "put") m.cache.put++;
}

/* اللقطة الكاملة — كل بُعد منفصل، ومفيش مجموع واحد */
export function metricsSnapshot() {
  return {
    scope: "per-isolate",
    persisted: false,
    startedAt: m.startedAt,
    uptimeMs: Date.now() - m.startedAt,
    lastMinute: m.lastMinute,
    currentMinute: {
      at: m.minute.at,
      requests: m.minute.requests,
      supabase: m.minute.supabase,
      kv: m.minute.kv,
      cache: m.minute.cache,
    },
    requests: {
      total: m.requests.total,
      byRoute: { ...m.requests.byRoute },
      byStatus: { ...m.requests.byStatus },
    },
    supabase: {
      calls: m.supabase.calls,
      rows: m.supabase.rows,
      failures: m.supabase.failures,
      byRpc: { ...m.supabase.byRpc },
    },
    kv: { reads: m.kv.reads, writes: m.kv.writes, byKey: { ...m.kv.byKey } },
    cache: { ...m.cache },
  };
}

/* للاختبارات فقط */
export function resetMetrics() { m = fresh(); }
