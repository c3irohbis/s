import {handleSheets} from './sheets-routes.js';
import {handleLectures} from './lectures-routes.js';
import {handleExams} from './exams-routes.js';
import {handleSections} from './sections-routes.js';
import {handleStudySchedule} from './studyschedule-routes.js';
import {handleMilitary} from './military-routes.js';
import {handleTuition} from './tuition-routes.js';
import {handleMyDocs} from './mydocs-routes.js';
import {handleAttendance} from './attendance-routes.js';
import {handleNews} from './news-routes.js';
import {handleNotifications} from './notifications-routes.js';
import {handleAuthority,drainAuthority} from './authority-routes.js';
import {handleSignup,handleMailStats} from './signup-routes.js';
import {handleAI} from './ai-routes.js';
import {getAISnapshot,invalidateAllAISnapshots,cleanSnapshotField} from './ai-context.js';
import {recordRequest,recordSupabase,recordKv,recordCache,metricsSnapshot} from './metrics.js';
/* مفتاح المسار لسجل القياس: طريقة + مسار فقط، بدون استعلام ولا هوية */
function _routeOf(request){try{const u=new URL(request.url);return request.method+' '+u.pathname;}catch(_){return 'unknown';}}

/* ══════════════════════════════════════════════════════════════════
   bliss-gateway — بوابة «بليس» (المرحلة 1: الأساس)
   المرحلة 1: GET /v1/health و GET /v1/config. المرحلة 2 (كارت التعليمات التجريبي):
     GET  /v1/content/instructions            قراءة الكارت من Supabase (وضع gateway فقط، وإلا 503)
     POST /v1/admin/sync/instructions         مزامنة مفتاح أو ?all=1 — المالك فقط
     GET  /v1/admin/reconcile/instructions    فحص فقط — المالك فقط
     POST /v1/admin/reconcile/instructions/fix إصلاح يدوي — المالك فقط
     GET  /v1/admin/shadow/instructions       مقارنة وتسجيل أعداد في shadow_log — المالك فقط
   الأسرار والإعدادات في متغيرات بيئة الـ Worker فقط (لا شيء في الكود):
     FIREBASE_PROJECT_ID  (Variable)  معرّف مشروع Firebase
     OWNER_UID            (Variable)  UID المالك الثابت (يطابق isOwner() في القواعد)
     ALLOWED_ORIGINS      (Variable)  أصول مسموحة مفصولة بفواصل
     FLAGS_DEFAULT        (Variable, اختياري) JSON افتراضي لمفاتيح الكروت
     FLAGS                (KV Binding) مفتاح `flags` — JSON { <cardKey>: "firebase"|"shadow"|"gateway" }
     SUPABASE_URL         (Variable)  رابط مشروع Supabase
     SUPABASE_SERVICE_KEY (Secret)    مفتاح service_role — في الـ Worker فقط، لا يصل المتصفح أبدًا
   ══════════════════════════════════════════════════════════════════ */

const V = 1;
// الكروت المعروفة (مفاتيح forum-badges). الافتراضي لأي كارت: firebase
const CARD_KEYS = ["news","lectures","exams","sections","studySchedule","sheets","records","lostFound","military","instructions","tuition","mydocs","attendance","ai"];
const VALID_MODES = new Set(["firebase","shadow","gateway","supabase"]);
const OWNER_PREVIEW = "gateway-owner"; // قيمة KV: بوابة للمالك فقط، وshadow للباقين (تدرّج 2.5)

/* ── أدوات base64url ── */
const b64uToBytes = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/* ── CORS: أصل الموقع حرفيًا، لا * ── */
function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
}
function originAllowed(request, env) {
  const o = request.headers.get("Origin");
  return o === null || allowedOrigins(env).includes(o); // بلا Origin = ليس متصفحًا؛ التوكن مطلوب على كل حال
}
function corsHeaders(request, env) {
  const o = request.headers.get("Origin");
  if (!o || !allowedOrigins(env).includes(o)) return { "Vary": "Origin" };
  return {
    "Access-Control-Allow-Origin": o,
    "Access-Control-Allow-Headers": "Authorization, Content-Type, If-None-Match, X-File-Name, X-Upload-Context",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
function ok(request, env, data, meta, extraHeaders) {
  return new Response(JSON.stringify({ v: V, data, etag: meta && meta.etag, ts: Date.now(), meta }), {
    status: 200,
    headers: { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", ...corsHeaders(request, env), ...(extraHeaders || {}) },
  });
}
function err(request, env, status, code) {
  return new Response(JSON.stringify({ error: { code, message: code } }), {
    status,
    headers: { "Content-Type": "application/json", "X-Content-Type-Options": "nosniff", ...corsHeaders(request, env) },
  });
}

/* ── تحديد المعدل: عدادات ذاكرة لكل نسخة تنفيذ (أفضل جهد، ليست عالمية ولا دقيقة — موثق) ── */
const _rl = new Map();
function rateLimit(key, limit) {
  const now = Date.now(), win = 60e3;
  let e = _rl.get(key);
  if (!e || now >= e.reset) { e = { count: 0, reset: now + win }; _rl.set(key, e); }
  if (_rl.size > 10000) { for (const [k, v] of _rl) if (now >= v.reset) _rl.delete(k); }
  return ++e.count <= limit;
}

/* ── التحقق من Firebase ID token (RS256 بمفاتيح Google العامة) ── */
let _jwks = { until: 0, keys: null };
async function getJwks(force) {
  if (!force && _jwks.keys && _jwks.until > Date.now()) return _jwks.keys;
  const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!r.ok) throw new Error("jwks");
  const maxAge = Number(((r.headers.get("Cache-Control") || "").match(/max-age=(\d+)/) || [])[1] || 300);
  _jwks = { until: Date.now() + Math.min(3600, maxAge) * 1000, keys: (await r.json()).keys };
  return _jwks.keys;
}
async function verifyToken(idToken, projectId) {
  const parts = String(idToken || "").split(".");
  if (parts.length !== 3) throw new Error("malformed");
  const header = JSON.parse(new TextDecoder().decode(b64uToBytes(parts[0])));
  const payload = JSON.parse(new TextDecoder().decode(b64uToBytes(parts[1])));
  if (header.alg !== "RS256") throw new Error("alg"); // يرفض none وأي خوارزمية أخرى
  let jwk = (await getJwks(false)).find(k => k.kid === header.kid);
  if (!jwk) jwk = (await getJwks(true)).find(k => k.kid === header.kid); // تدوير المفاتيح: إعادة جلب عند غياب kid
  if (!jwk) throw new Error("kid");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const good = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64uToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!good) throw new Error("sig");
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) throw new Error("aud");
  if (payload.iss !== "https://securetoken.google.com/" + projectId) throw new Error("iss");
  if (!payload.sub || typeof payload.sub !== "string") throw new Error("sub");
  if (!(payload.exp > now)) throw new Error("exp");
  if (typeof payload.iat !== "number" || payload.iat > now + 60) throw new Error("iat");
  if (typeof payload.auth_time !== "number" || payload.auth_time > now + 60) throw new Error("auth_time");
  return payload; // صلاحية التوكن ليست صلاحيات المستخدم داخل الموقع
}

/* ── بصمة ETag: هاش لحالة الكروت الحالية ── */
async function sha256hex(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}

/* ── مفاتيح الكروت: KV flags ثم المتغير الافتراضي ثم firebase (لا ينهار عند غياب KV) ── */
async function readFlags(env) {
  let raw = null;
  try { if (env.FLAGS) { recordKv("read", "flags"); raw = await env.FLAGS.get("flags", { type: "json" }); } } catch (_) { raw = null; }
  if (!raw || typeof raw !== "object") {
    try { raw = JSON.parse(env.FLAGS_DEFAULT || "{}"); } catch (_) { raw = {}; }
  }
  const cards = {};
  for (const k of CARD_KEYS) cards[k] = (VALID_MODES.has(raw[k]) || raw[k] === OWNER_PREVIEW || raw[k] === "supabase-owner") ? raw[k] : "firebase";
  return cards;
}

/* مفتاح تجميد مستقل عن readFlags: التجميد مفعّل فقط عندما تكون القيمة "on" حرفيًا.
   غياب المفتاح أو قيمته "off" = غير مجمّد. فشل قراءة KV = مجمّد (فشل مقفول). */
async function adminFrozen(env) {
  try {
    const v = await env.FLAGS.get("admin_freeze");
    return v === "on";
  } catch (_) { return true; }
}

/* ═══ المرحلة 2: كارت التعليمات ← Supabase ═══ */
const INSTR = {
  MAX_ITEMS: 200,            // 2.9: أقصى عناصر المجموعة
  MAX_BLOCKS: 100,           // 2.9: أقصى كتل لكل عنصر (التطبيق يحدّ 60 عند الحفظ)
  MAX_TEXT: 5000,            // MAX_TEXT في js/instructions.js
  MAX_RESP_BYTES: 256 * 1024,
  MAX_SYNC_BODY: 64 * 1024,
  CACHE_TTL_S: 60,
  FS_PAGE_SIZE: 300,
};

/* تحويل حقول Firestore REST إلى قيم JS */
function fsDecode(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fsDecode);
  if ("mapValue" in v) {
    const o = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) o[k] = fsDecode(val);
    return o;
  }
  return null;
}

/* قراءة مستند واحد من Firestore بتوكن المالك — يميّز 404 القاطع عن أي فشل آخر */
async function fsGetDoc(env, key, token) {
  let r;
  try {
    r = await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/instructions/${encodeURIComponent(key)}`, {
      headers: { "Authorization": "Bearer " + token },
    });
  } catch (_) { return { status: "network" }; }
  if (r.status === 404) {
    // نتأكد أنه NOT_FOUND حقيقي في جسم الرد وليس صفحة خطأ
    let is404 = false;
    try { const j = await r.json(); is404 = j && j.error && (j.error.status === "NOT_FOUND" || j.error.code === 404); } catch (_) { is404 = false; }
    return is404 ? { status: "not_found" } : { status: "error", code: 404 };
  }
  if (!r.ok) return { status: "error", code: r.status };
  try { return { status: "ok", doc: await r.json() }; } catch (_) { return { status: "error", code: r.status }; }
}

/* قائمة المجموعة كاملة بترقيم الصفحات — complete=false عند أي صفحة فاشلة (يلغي قرارات الحذف) */
async function fsListAll(env, token) {
  const docs = [];
  let pageToken = null;
  for (let page = 0; page < 50; page++) {
    const u = new URL(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/instructions`);
    u.searchParams.set("pageSize", String(INSTR.FS_PAGE_SIZE));
    if (pageToken) u.searchParams.set("pageToken", pageToken);
    let r;
    try { r = await fetch(u.toString(), { headers: { "Authorization": "Bearer " + token } }); }
    catch (_) { return { status: "network", docs: [], complete: false }; }
    if (!r.ok) return { status: "error", code: r.status, docs: [], complete: false };
    let j;
    try { j = await r.json(); } catch (_) { return { status: "error", code: r.status, docs: [], complete: false }; }
    for (const d of (j.documents || [])) docs.push(d);
    pageToken = j.nextPageToken || null;
    if (!pageToken) return { status: "ok", docs, complete: true }; // آخر صفحة بلا nextPageToken
  }
  return { status: "error", code: "too-many-pages", docs: [], complete: false };
}

/* فك مستند تعليمات إلى الشكل الداخلي + تحقق الشكل قبل الكتابة (2.3) */
function fsDocToInstruction(doc) {
  const key = decodeURIComponent((doc.name || "").split("/").pop() || "");
  const f = doc.fields || {};
  const item = {
    featureKey: fsDecode(f.featureKey) ?? key,
    featureTitle: fsDecode(f.featureTitle) ?? "",
    blocks: fsDecode(f.blocks) ?? [],
    createdAt: fsDecode(f.createdAt) ?? null,
    updatedAt: fsDecode(f.updatedAt) ?? null,
    updatedBy: fsDecode(f.updatedBy) ?? "",
    sourceUpdateTime: doc.updateTime || null, // ساعة خادم Firestore
  };
  if (!Array.isArray(item.blocks)) return { error: "blocks-not-array" };
  if (item.blocks.length > INSTR.MAX_BLOCKS) return { error: "too-many-blocks" };
  for (const b of item.blocks) {
    if (!b || typeof b !== "object" || !["h", "p", "img"].includes(b.t)) return { error: "bad-block-type" };
    if (typeof b.v !== "string") return { error: "bad-block-value" };
    if (b.t === "img") {
      if (!/^https:\/\/res\.cloudinary\.com\//.test(b.v)) return { error: "bad-image-url" }; // Cloudinary فقط
    } else if (b.v.length > INSTR.MAX_TEXT) return { error: "text-too-long" };
  }
  return { key, item };
}

/* بصمة المحتوى — c2. الشكل القانوني ثابت: blocks ثم featureTitle */
const DIGEST_ALGO = "c2";
function canonicalContent(featureTitle, blocks) {
  const t = (featureTitle == null) ? "" : String(featureTitle);
  const b = (blocks || []).map(x => ({ t: x.t, v: x.v }));
  return JSON.stringify({ blocks: b, featureTitle: t });
}
async function contentDigest(featureTitle, blocks) {
  return sha256hex(canonicalContent(featureTitle, blocks));
}
/* نسخة Firestore RFC3339 ← (sec, nsec) بدقة كاملة */
function versionParts(sv) {
  if (typeof sv !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(sv);
  if (!m) return null;
  const Y=+m[1], Mo=+m[2], D=+m[3], H=+m[4], Mi=+m[5], S=+m[6];
  if (Mo<1||Mo>12||D<1||D>31||H>23||Mi>59||S>59) return null;
  const ms = Date.UTC(Y, Mo-1, D, H, Mi, S);
  const dt = new Date(ms);
  if (dt.getUTCFullYear()!==Y || dt.getUTCMonth()!==Mo-1 || dt.getUTCDate()!==D) return null;
  let sec = Math.floor(ms / 1000);
  if (m[8] !== "Z") {
    const oh=+m[8].slice(1,3), om=+m[8].slice(4,6);
    if (oh>23 || om>59) return null;
    const sign = m[8][0] === "-" ? -1 : 1;
    sec -= sign * (oh * 3600 + om * 60);
  }
  const frac = (m[7] || "").padEnd(9, "0");
  return { sec, nsec: Number(frac) };
}

/* Supabase PostgREST بمفتاح الخدمة — لا يُستدعى من المتصفح أبدًا */
async function sb(env, path, opts) {
  opts = opts || {};
  let r;
  try {
    r = await fetch(env.SUPABASE_URL.replace(/\/$/, "") + "/rest/v1" + path, {
      method: opts.method || "GET",
      ...(opts.timeoutMs?{signal:AbortSignal.timeout(opts.timeoutMs)}:{}),
      headers: {
        "apikey": env.SUPABASE_SERVICE_KEY,
        "Authorization": "Bearer " + env.SUPABASE_SERVICE_KEY,
        "Content-Type": "application/json",
        ...(opts.prefer ? { "Prefer": opts.prefer } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (_) { recordSupabase(path, false, null); return { ok: false, network: true }; }
  let data = null;
  const txt = await r.text();
  if (txt) { try { data = JSON.parse(txt); } catch (_) { data = txt; } }
  recordSupabase(path, r.ok, data);
  return { ok: r.ok, status: r.status, data };
}

async function sbGetInstructions(env) {
  const r = await sb(env, "/instructions?select=feature_key,feature_title,blocks,created_at,updated_at,updated_by,synced_at,content_hash,state_seq,resolved_seq,applied_source_version,applied_source_digest,applied_digest_algo&deleted_at=is.null&order=feature_key.asc&limit=1000");
  if (!r.ok || !Array.isArray(r.data)) return { ok: false, status: r.status };
  return { ok: true, rows: r.data };
}
async function sbGetSyncState(env) {
  const r = await sb(env, "/sync_state?select=*&card_key=eq.instructions&limit=1");
  if (!r.ok || !Array.isArray(r.data)) return null;
  return r.data[0] || null;
}
async function sbSetSyncState(env, patch) {
  await sb(env, "/sync_state", {
    method: "POST", prefer: "resolution=merge-duplicates,return=minimal",
    body: { card_key: "instructions", ...patch },
  });
}
function rpcReason(r) {
  const code = r.data && r.data.code === "P0001" ? String(r.data.message || "") : "";
  return code || "supabase_error";
}
async function sbUpsertInstructionV2(env, key, item, vp, digest) {
  const r = await sb(env, "/rpc/upsert_instruction_v2", {
    method: "POST",
    body: {
      p_feature_key: key, p_feature_title: item.featureTitle, p_blocks: item.blocks,
      p_source_version: item.sourceVersion,
      p_source_sec: vp ? vp.sec : null, p_source_nsec: vp ? vp.nsec : null,
      p_source_digest: digest, p_digest_algo: DIGEST_ALGO,
      p_created_at: item.createdAt, p_updated_at: item.updatedAt, p_updated_by: item.updatedBy,
    },
  });
  if (!r.ok) return { ok: false, reason: rpcReason(r), status: r.status };
  return { ok: true, result: typeof r.data === "string" ? r.data : String(r.data) };
}
async function sbAdoptSource(env, key, item, vp, digest, expectedVersion) {
  const r = await sb(env, "/rpc/adopt_source_v2", {
    method: "POST",
    body: {
      p_feature_key: key, p_feature_title: item.featureTitle, p_blocks: item.blocks,
      p_expected_source_version: expectedVersion,
      p_source_sec: vp ? vp.sec : null, p_source_nsec: vp ? vp.nsec : null,
      p_source_digest: digest, p_digest_algo: DIGEST_ALGO,
      p_updated_at: item.updatedAt, p_updated_by: item.updatedBy,
    },
  });
  if (!r.ok) return { ok: false, reason: rpcReason(r), status: r.status };
  return { ok: true, result: typeof r.data === "string" ? r.data : String(r.data) };
}
async function sbSoftDeleteV2(env, key, reason) {
  const r = await sb(env, "/rpc/soft_delete_instruction_v2", {
    method: "POST", body: { p_feature_key: key, p_reason: reason },
  });
  if (!r.ok) return { ok: false, reason: rpcReason(r), status: r.status };
  return { ok: true, result: typeof r.data === "string" ? r.data : String(r.data) };
}
async function sbCountLive(env) {
  const r = await sb(env, "/instructions?select=feature_key&deleted_at=is.null&limit=1000");
  return r.ok && Array.isArray(r.data) ? r.data.length : null;
}

/* صف Supabase ← شكل العميل الذي يتوقعه instructions.js (id + الحقول) */
function rowToClient(row) {
  return {
    id: row.feature_key,
    featureKey: row.feature_key,
    featureTitle: row.feature_title,
    blocks: row.blocks,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
    revision: row.content_hash || null,
  };
}

/* Instructions badge and per-user read marker also live only in Supabase. */
async function handleInstructionBadge(request,env,user,mark) {
  const mode=(await readFlags(env)).instructions;
  if(!(mode==='supabase'||mode==='supabase-owner'&&user.sub===env.OWNER_UID))return err(request,env,503,'disabled');
  const result=await sb(env,'/rpc/instruction_badge',{method:'POST',body:{p_uid:user.sub,p_mark:mark}});
  if(!result.ok||!Number.isInteger(result.data?.count))return err(request,env,502,'supabase_error');
  return ok(request,env,result.data,{complete:true,source:'supabase'},{'Cache-Control':'no-store'});
}

/* Authoritative instructions: no Firestore, no edge cache, no legacy sync state. */
async function handleAuthoritativeInstructionsRead(request, env) {
  const r = await sbGetInstructions(env);
  if (!r.ok) return err(request, env, 502, "supabase_error");
  if (r.rows.length > INSTR.MAX_ITEMS) return err(request, env, 502, "too_large");
  const items = r.rows.map(rowToClient);
  const etag = '"isa-' + (await sha256hex(JSON.stringify(items))).slice(0,24) + '"';
  const body = {v:V,data:items,etag,ts:Date.now(),meta:{complete:true,count:items.length,expected_count:items.length,version:V,generatedAt:Date.now(),etag,source:"supabase"}};
  if (new TextEncoder().encode(JSON.stringify(body)).length > INSTR.MAX_RESP_BYTES) return err(request,env,502,"too_large");
  return new Response(JSON.stringify(body),{headers:{"Content-Type":"application/json","Cache-Control":"no-store",...corsHeaders(request,env),"X-Content-Type-Options":"nosniff"}});
}
async function handleAuthoritativeInstructionsWrite(request, env, user) {
  if (!["supabase","supabase-owner"].includes((await readFlags(env)).instructions)) return err(request,env,503,"disabled");
  if (Number(request.headers.get("Content-Length")) > 65536) return err(request,env,413,"too_large");
  const reader=request.body?.getReader(); if(!reader)return err(request,env,400,"invalid-json");
  const chunks=[];let size=0;
  let timer;
  try {
    await Promise.race([(async()=>{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536){await reader.cancel();throw new Error('too_large');}chunks.push(value);}})(),new Promise((_,reject)=>{timer=setTimeout(()=>{reader.cancel().catch(()=>{});reject(new Error('body_timeout'));},10000);})]);
  } catch(e){try{await reader.cancel();}catch(_){}return err(request,env,e.message==='too_large'?413:408,e.message==='too_large'?'too_large':'body_timeout');}
  finally{clearTimeout(timer);reader.releaseLock();}
  const bytes=new Uint8Array(size);let at=0;for(const x of chunks){bytes.set(x,at);at+=x.length;}
  let raw;try{raw = new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch(_){return err(request,env,400,"invalid-utf8");}
  let b; try { b=JSON.parse(raw); } catch (_) {return err(request,env,400,"invalid-json");}
  const keys=["key","action","featureTitle","blocks","revision"];
  if (!b || typeof b!=="object" || Array.isArray(b) || Object.keys(b).some(k=>!keys.includes(k)) || !/^[A-Za-z0-9_-]{1,80}$/.test(b.key||"") || !["save","delete"].includes(b.action) || !(b.revision===null || typeof b.revision==="string"&&b.revision.length<=128)) return err(request,env,400,"invalid-input");
  if(b.action==="save") {
    if(typeof b.featureTitle!=="string" || b.featureTitle.length>200 || !Array.isArray(b.blocks) || !b.blocks.length || b.blocks.length>60) return err(request,env,400,"invalid-input");
    for(const x of b.blocks) {
      if(!x || typeof x!=="object" || Object.keys(x).some(k=>!['t','v'].includes(k)) || !['h','p','img'].includes(x.t) || typeof x.v!=="string" || !x.v.trim() || x.v.length>5000) return err(request,env,400,"bad-block");
      if(x.t==='img') {try {const u=new URL(x.v);if(u.protocol!=="https:"||u.hostname!=="res.cloudinary.com"||u.username||u.password||u.port)throw 0;}catch(_){return err(request,env,400,"bad-image-url");}}
    }
  }
  const r=await sb(env,"/rpc/mutate_instruction_authoritative",{method:"POST",body:{p_key:b.key,p_action:b.action,p_title:b.featureTitle||"",p_blocks:b.blocks||[],p_expected:b.revision,p_uid:user.sub}});
  if(!r.ok) {
    if(r.data?.code==='P0001' && r.data.message==='revision-conflict') {
      // An identical write retried after a lost response is a successful no-op.
      if(b.action==='save') {
        const now=await sbGetInstructions(env); const row=now.ok&&now.rows.find(x=>x.feature_key===b.key);
        if(row&&row.feature_title===b.featureTitle&&JSON.stringify(row.blocks)===JSON.stringify(b.blocks)) return ok(request,env,rowToClient(row),{complete:true,source:'supabase'},{'Cache-Control':'no-store'});
      }
      return err(request,env,409,'revision-conflict');
    }
    if(r.data?.code==='P0001'&&['item-limit','card-size-limit'].includes(r.data.message))return err(request,env,409,r.data.message);
    return err(request,env,502,'supabase_error');
  }
  return ok(request,env,b.action==='delete'?r.data:rowToClient(r.data),{complete:true,source:'supabase'},{'Cache-Control':'no-store'});
}

/* مسار القراءة: GET /v1/content/instructions */
async function handleInstructionsContent(request, env, user, cards) {
  if (cards.instructions === "supabase" || (cards.instructions === "supabase-owner" && user.sub === env.OWNER_UID)) return handleAuthoritativeInstructionsRead(request, env);
  // 2.7/4: الكارت لازم يكون gateway (أو gateway-owner مع طالب هو المالك) وإلا 503 disabled
  const allowed = cards.instructions === "gateway" || (cards.instructions === "gateway-owner" && user.sub === env.OWNER_UID);
  if (!allowed) return err(request, env, 503, "disabled");

  const cacheKey = new Request("https://bliss-cache.internal/v1/content/instructions");
  const inm = request.headers.get("If-None-Match");
  try {
    const cached = await caches.default.match(cacheKey);
    recordCache(cached ? "hit" : "miss");
    if (cached) {
      const etag = cached.headers.get("ETag");
      if (inm && etag && inm.split(",").map(s => s.trim()).includes(etag)) {
        recordCache("notModified");
        return new Response(null, { status: 304, headers: { ...corsHeaders(request, env), "ETag": etag, "Cache-Control": "max-age=" + INSTR.CACHE_TTL_S, "X-Cache": "HIT", "X-Content-Type-Options": "nosniff" } });
      }
      // Headers لا تُفرد بالـspread ({...cached.headers} = {})؛ تُنسخ بـnew Headers وإلا ضاعت ETag/Cache-Control عن إصابات الكاش
      const h = new Headers(cached.headers);
      const co = corsHeaders(request, env);
      for (const k in co) h.set(k, co[k]);
      h.set("X-Cache", "HIT");
      return new Response(cached.body, { status: 200, headers: h });
    }
  } catch (_) { /* الكاش أفضل جهد */ }

  const [rowsR, state] = await Promise.all([sbGetInstructions(env), sbGetSyncState(env)]);
  if (!rowsR.ok) return err(request, env, 502, "supabase_error");
  const rows = rowsR.rows;
  const expected = state && typeof state.expected_count === "number" ? state.expected_count : 0;
  // 2.8: الفراغ يُقبل فقط إذا expected_count == 0، وإلا 502 (مشكلة مزامنة لا كارت فارغ)
  if (rows.length === 0 && expected > 0) return err(request, env, 502, "empty_unexpected");
  if (rows.length > INSTR.MAX_ITEMS) return err(request, env, 502, "too_large");

  const items = rows.map(rowToClient);
  const fingerprint = await sha256hex(rows.map(r => r.feature_key + ":" + (r.content_hash || "")).join("|") + "#" + rows.length);
  const etag = '"ins-' + fingerprint.slice(0, 24) + '"';
  const meta = {
    complete: true, count: items.length, expected_count: expected,
    version: V, generatedAt: Date.now(), etag,
  };
  const body = JSON.stringify({ v: V, data: items, etag, ts: Date.now(), meta });
  if (new TextEncoder().encode(body).length > INSTR.MAX_RESP_BYTES) return err(request, env, 502, "too_large");

  const headers = {
    "Content-Type": "application/json", "X-Content-Type-Options": "nosniff",
    "Cache-Control": "max-age=" + INSTR.CACHE_TTL_S, "ETag": etag, "X-Cache": "MISS",
    ...corsHeaders(request, env),
  };
  if (inm && inm.split(",").map(s => s.trim()).includes(etag))
    return new Response(null, { status: 304, headers });
  const res = new Response(body, { status: 200, headers });
  try { recordCache("put"); await caches.default.put(cacheKey, new Response(body, { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "max-age=" + INSTR.CACHE_TTL_S, "ETag": etag, "X-Content-Type-Options": "nosniff" } })); } catch (_) {}
  return res;
}

/* مسح كاش المركز الحالي بعد مزامنة ناجحة (أفضل جهد — 2.2) */
async function bustInstructionsCache() {
  try { await caches.default.delete(new Request("https://bliss-cache.internal/v1/content/instructions")); } catch (_) {}
}

/* مزامنة مفتاح واحد: Firestore (بتوكن المالك) ← تحقق ← Supabase RPC */
async function syncOne(env, key, token) {
  const got = await fsGetDoc(env, key, token);
  if (got.status === "not_found") {
    // حذف فقط عند 404 قاطع — حذف ناعم بسبب مصدر
    const del = await sbSoftDeleteV2(env, key, "source_missing");
    if (!del.ok) return { key, action: "delete_failed", reason: del.reason };
    return { key, action: del.result }; // deleted | already_deleted | not_found | owner_ahead
  }
  if (got.status !== "ok") return { key, action: "firestore_error", code: got.code || got.status }; // لا تغيير إطلاقًا
  const parsed = fsDocToInstruction(got.doc);
  if (parsed.error) return { key, action: "invalid_shape", reason: parsed.error };
  const vp = versionParts(parsed.item.sourceVersion);
  if (!vp) return { key, action: "invalid_version", reason: "bad-source-version" };
  const digest = await contentDigest(parsed.item.featureTitle, parsed.item.blocks);
  const up = await sbUpsertInstructionV2(env, key, parsed.item, vp, digest);
  if (!up.ok) return { key, action: up.reason === "supabase_error" ? "supabase_error" : "rejected", reason: up.reason, code: up.status };
  return { key, action: up.result };
}

/* تصنيف نتائج المزامنة: التخطي لا يكسر complete */
function summarize(results) {
  const c = { applied:0, noop:0, skipped_owner_ahead:0, rejected_stale:0,
              deleted:0, deleted_orphan:0, already_deleted:0, not_found:0, unknown:0,
              invalid_version:0, failed:0 };
  for (const r of results) {
    if (r.action === "owner_ahead") c.skipped_owner_ahead++;
    else if (r.action === "stale_rejected" || r.action === "deleted_rejected"
             || r.action === "deleted_stale" || r.action === "version_content_conflict"
             || r.action === "digest_algo_mismatch") c.rejected_stale++;
    else if (r.action === "deleted" || r.action === "deleted_orphan") c.deleted++;
    else if (r.action === "already_deleted" || r.action === "skipped_already_deleted") c.already_deleted++;
    else if (r.action === "skipped_owner_ahead") c.skipped_owner_ahead++;
    else if (r.action === "invalid_version") c.invalid_version++;
    else if (r.action === "not_found") c.not_found++;
    else if (r.action === "unknown") c.unknown++;
    else if (r.action === "applied") c.applied++;
    else if (r.action === "noop") c.noop++;
    else c.failed++;
  }
  return c;
}

/* POST /v1/admin/sync/instructions — المالك فقط */
async function handleSync(request, env, user) {
  const url = new URL(request.url);
  const len = Number(request.headers.get("Content-Length") || 0);
  if (len > INSTR.MAX_SYNC_BODY) return err(request, env, 413, "too_large");
  let body = {};
  const raw = await request.text();
  if (raw.length > INSTR.MAX_SYNC_BODY) return err(request, env, 413, "too_large");
  if (raw) { try { body = JSON.parse(raw); } catch (_) { return err(request, env, 400, "bad-json"); } }
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "")[1];

  if (url.searchParams.get("all") === "1") {
    // إعادة مزامنة كاملة: حارس القائمة الفارغة + لا حذف أيتام إلا بعد ترقيم مكتمل
    const list = await fsListAll(env, token);
    if (!list.complete) return err(request, env, 502, "firestore_incomplete"); // يلغي كل قرارات الحذف
    const live = await sbCountLive(env);
    if (list.docs.length === 0 && live !== null && live > 0 && url.searchParams.get("confirm") !== "1")
      return err(request, env, 409, "confirm_required"); // قائمة فارغة وفيه صفوف: أوقف ما لم confirm=1
    // جرد Supabase أولًا: فشله يمنع أي كتابة جزئية
    const preRows = await sbGetInstructions(env);
    if (!preRows.ok) return err(request, env, 502, "supabase_inventory_failed");
    const seen = new Set();
    const results = [];
    for (const d of list.docs) {
      const key = decodeURIComponent((d.name || "").split("/").pop() || "");
      seen.add(key);
      const parsed = fsDocToInstruction(d);
      if (parsed.error) { results.push({ key, action: "invalid_shape", reason: parsed.error }); continue; }
      const vp = versionParts(parsed.item.sourceVersion);
      if (!vp) { results.push({ key, action: "invalid_version", reason: "bad-source-version" }); continue; }
      const digest = await contentDigest(parsed.item.featureTitle, parsed.item.blocks);
      const up = await sbUpsertInstructionV2(env, key, parsed.item, vp, digest);
      results.push({ key, action: up.ok ? up.result : (up.reason === "supabase_error" ? "supabase_error" : "rejected"), reason: up.ok ? undefined : up.reason });
    }
    // الأيتام: حذف ناعم فقط بعد اكتمال الترقيم (تحقق أعلاه)
    const rowsR = preRows;
    {
      for (const row of rowsR.rows) {
        if (!seen.has(row.feature_key)) {
          const del = await sbSoftDeleteV2(env, row.feature_key, "orphan");
          results.push({ key: row.feature_key,
            action: del.ok ? (del.result === "deleted" ? "deleted_orphan" : "skipped_" + del.result) : "delete_failed",
            reason: del.ok ? undefined : del.reason });
        }
      }
    }
    const summary = summarize(results);
    const status = summary.failed > 0 ? "failed" : ((summary.skipped_owner_ahead + summary.already_deleted) > 0 ? "ok_with_skips" : "ok");
    await sbSetSyncState(env, { expected_count: list.docs.length, last_reconciled_at: new Date().toISOString(), status });
    await bustInstructionsCache();
    return ok(request, env, { results, total: list.docs.length, summary, status },
      { complete: summary.failed === 0, count: results.length, version: V, generatedAt: Date.now() });
  }

  const key = typeof body.key === "string" ? body.key : null;
  if (!key) return err(request, env, 400, "missing-key");
  const result = await syncOne(env, key, token);
  if (result.action === "firestore_error") return err(request, env, 502, "firestore_error"); // تنبيه: لا تغيير
  if (result.action === "invalid_shape") return err(request, env, 422, "invalid_shape");
  if (result.action === "supabase_error" || result.action === "delete_failed") return err(request, env, 502, "supabase_error");
  const count = await sbCountLive(env);
  if (count !== null) await sbSetSyncState(env, { expected_count: count, status: "ok" });
  await bustInstructionsCache();
  return ok(request, env, { results: [result] }, { complete: true, count: 1, version: V, generatedAt: Date.now() });
}

/* مقارنة Firestore ↔ Supabase — مشتركة بين المصالحة والـ shadow */
async function compareInstructions(env, token) {
  const list = await fsListAll(env, token);
  if (!list.complete) return { ok: false, reason: "firestore_incomplete", code: list.code || list.status };
  const rowsR = await sbGetInstructions(env);
  if (!rowsR.ok) return { ok: false, reason: "supabase_error", code: rowsR.status };
  const sbByKey = new Map(rowsR.rows.map(r => [r.feature_key, r]));
  const fsByKey = new Map();
  const missing = [], stale = [], orphan = [], ownerPending = [], digestPending = [];
  let fsError = null;
  for (const d of list.docs) {
    const key = decodeURIComponent((d.name || "").split("/").pop() || "");
    const parsed = fsDocToInstruction(d);
    if (parsed.error) { fsError = parsed.error; fsByKey.set(key, { error: parsed.error }); continue; }
    const digest = await contentDigest(parsed.item.featureTitle, parsed.item.blocks);
    const vp = versionParts(parsed.item.sourceVersion);
    fsByKey.set(key, { item: parsed.item, digest, vp });
    const row = sbByKey.get(key);
    if (!row) { missing.push(key); continue; }
    if (Number(row.state_seq) > Number(row.resolved_seq)) { ownerPending.push(key); continue; }
    if (row.applied_source_digest == null) { digestPending.push(key); continue; }
    if (digest !== row.applied_source_digest) stale.push(key);
  }
  for (const row of rowsR.rows) if (!fsByKey.has(row.feature_key)) orphan.push(row.feature_key);
  if (fsError) return { ok: false, reason: "firestore_shape_error", code: fsError, counts: null };
  return {
    ok: true, missing, stale, orphan, ownerPending, digestPending,
    counts: { firestore: fsByKey.size, supabase: rowsR.rows.length, missing: missing.length, stale: stale.length,
              orphan: orphan.length, owner_pending: ownerPending.length, digest_pending: digestPending.length },
    fsError, list, sbRows: rowsR.rows, fsByKey,
  };
}

/* GET /v1/admin/reconcile/instructions — فحص فقط، لا يغيّر شيئًا */
async function handleReconcile(request, env, user) {
  const cmp = await compareInstructions(env, /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "")[1]);
  if (!cmp.ok) return err(request, env, 502, cmp.reason);
  return ok(request, env, { missing: cmp.missing, stale: cmp.stale, orphan: cmp.orphan, ownerPending: cmp.ownerPending, digestPending: cmp.digestPending, counts: cmp.counts, fsShapeError: cmp.fsError },
    { complete: true, count: cmp.counts.firestore, version: V, generatedAt: Date.now() });
}

/* POST /v1/admin/reconcile/instructions/fix — إصلاح يدوي بقرار المالك */
async function handleReconcileFix(request, env, user) {
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "")[1];
  const cmp = await compareInstructions(env, token);
  if (!cmp.ok) return err(request, env, 502, cmp.reason); // صفحة فاشلة = لا حذف إطلاقًا
  const applied = [];
  for (const key of [...cmp.missing, ...cmp.stale, ...cmp.digestPending]) {
    const f = cmp.fsByKey.get(key);
    if (!f || f.error) continue;
    if (!f.vp) { applied.push({ key, action: "invalid_version", reason: "bad-source-version" }); continue; }
    const up = await sbUpsertInstructionV2(env, key, f.item, f.vp, f.digest);
    applied.push({ key, action: up.ok ? up.result : (up.reason === "supabase_error" ? "supabase_error" : "rejected"), reason: up.ok ? undefined : up.reason });
  }
  for (const key of cmp.orphan) {
    const del = await sbSoftDeleteV2(env, key, "orphan");
    applied.push({ key, action: del.ok ? (del.result === "deleted" ? "deleted_orphan" : "skipped_" + del.result) : "delete_failed", reason: del.ok ? undefined : del.reason });
  }
  const fixSummary = summarize(applied);
  const fixStatus = fixSummary.failed > 0 ? "failed" : ((fixSummary.skipped_owner_ahead + fixSummary.already_deleted) > 0 ? "ok_with_skips" : "ok");
  const fixComplete = fixSummary.failed === 0 && fixSummary.invalid_version === 0;
  const reconciliation = cmp.ok ? "clean" : "unknown";
  await sbSetSyncState(env, { expected_count: cmp.counts.firestore,
    ...(fixStatus === "failed" ? {} : { last_reconciled_at: new Date().toISOString() }), status: fixStatus });
  if (fixStatus !== "failed") await bustInstructionsCache();
  if (!fixComplete) await bustInstructionsCache();
  return ok(request, env, { applied, before: cmp.counts, summary: fixSummary, status: fixStatus,
      reconciliation, complete: fixComplete },
    { complete: fixComplete, count: applied.length, version: V, generatedAt: Date.now() });
}

/* POST /v1/admin/content/instructions/apply-source — قرار المالك باعتماد نسخة المصدر */
async function handleAdoptSource(request, env, user) {
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "")[1];
  const raw = await request.text();
  if (raw.length > INSTR.MAX_SYNC_BODY) return err(request, env, 413, "too_large");
  let body = {};
  if (raw) { try { body = JSON.parse(raw); } catch (_) { return err(request, env, 400, "bad-json"); } }
  const key = typeof body.key === "string" ? body.key : null;
  const expected = typeof body.expected_source_version === "string" ? body.expected_source_version : null;
  if (!key || !expected) return err(request, env, 400, "missing-fields");
  const got = await fsGetDoc(env, key, token);
  if (got.status !== "ok") return err(request, env, 409, "source_unavailable");
  if ((got.doc.updateTime || "") !== expected) return err(request, env, 409, "source_changed");
  const parsed = fsDocToInstruction(got.doc);
  if (parsed.error) return err(request, env, 422, "invalid_shape");
  const vp = versionParts(parsed.item.sourceVersion);
  if (!vp) return err(request, env, 422, "invalid_version");
  const digest = await contentDigest(parsed.item.featureTitle, parsed.item.blocks);
  const up = await sbAdoptSource(env, key, parsed.item, vp, digest, expected);
  if (!up.ok) {
    const known = ["bad-digest-algo","invalid-block","invalid-input","bad-source-timestamp","not_found","not_pending","pending_changed"];
    if (known.includes(up.reason)) return err(request, env, 422, up.reason);
    return err(request, env, 502, "supabase_error");
  }
  if (up.result === "adopted") await bustInstructionsCache();
  return ok(request, env, { key, result: up.result },
    { complete: true, count: up.result === "adopted" ? 1 : 0, version: V, generatedAt: Date.now() });
}

/* GET /v1/admin/shadow/instructions — مقارنة وتسجيل أعداد فقط في shadow_log */
async function handleShadow(request, env, user) {
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "")[1];
  const cmp = await compareInstructions(env, token);
  const sourceErrors = { firestore: cmp.ok || cmp.reason !== "firestore_incomplete" ? 0 : 1, supabase: cmp.ok || cmp.reason !== "supabase_error" ? 0 : 1 };
  const compared = cmp.ok ? cmp.counts.firestore : 0;
  const mismatched = cmp.ok ? cmp.counts.missing + cmp.counts.stale + cmp.counts.orphan : 0;
  const diffTypes = cmp.ok ? { missing: cmp.counts.missing, hash: cmp.counts.stale, orphan: cmp.counts.orphan } : null;
  await sb(env, "/shadow_log", {
    method: "POST", prefer: "return=minimal",
    body: { compared, matched: compared - mismatched, mismatched, diff_types: diffTypes, source_errors: sourceErrors },
  });
  if (!cmp.ok) return err(request, env, 502, cmp.reason);
  return ok(request, env, { compared, matched: compared - mismatched, mismatched, diff_types: diffTypes },
    { complete: true, count: compared, version: V, generatedAt: Date.now() });
}


/* Authenticated uploads. Secrets stay in Worker bindings, never in browser code. */
const MEDIA_CLOUD = 'h198yuha';
const MEDIA_FORMATS = Object.freeze({
 jpg:['image/jpeg','image'],jpeg:['image/jpeg','image'],png:['image/png','image'],gif:['image/gif','image'],webp:['image/webp','image'],
 pdf:['application/pdf','raw'],txt:['text/plain','raw'],csv:['text/csv','raw'],
 doc:['application/msword','raw'],docx:['application/vnd.openxmlformats-officedocument.wordprocessingml.document','raw'],
 xls:['application/vnd.ms-excel','raw'],xlsx:['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','raw'],
 ppt:['application/vnd.ms-powerpoint','raw'],pptx:['application/vnd.openxmlformats-officedocument.presentationml.presentation','raw'],
 zip:['application/zip','raw'],rar:['application/vnd.rar','raw'], '7z':['application/x-7z-compressed','raw'],
 mp3:['audio/mpeg','video'],wav:['audio/wav','video'],ogg:['audio/ogg','video'],m4a:['audio/mp4','video'],webm:['audio/webm','video'],
 mp4:['video/mp4','video'],mov:['video/quicktime','video']
});
function mediaMagic(ext,b) {
 const ascii=(s,n=0)=>s.split('').every((c,i)=>b[n+i]===c.charCodeAt(0));
 if(['jpg','jpeg'].includes(ext))return b[0]===255&&b[1]===216&&b[2]===255;
 if(ext==='png')return b[0]===137&&ascii('PNG\r\n\x1a\n',1);
 if(ext==='gif')return ascii('GIF87a')||ascii('GIF89a');
 if(ext==='webp')return ascii('RIFF')&&ascii('WEBP',8);
 if(ext==='pdf')return ascii('%PDF-');
 if(['docx','xlsx','pptx','zip'].includes(ext))return ascii('PK')&&[3,5,7].includes(b[2]);
 if(['doc','xls','ppt'].includes(ext))return [208,207,17,224,161,177,26,225].every((x,i)=>b[i]===x);
 if(ext==='rar')return ascii('Rar!');
 if(ext==='7z')return [55,122,188,175,39,28].every((x,i)=>b[i]===x);
 if(ext==='mp3')return ascii('ID3')||(b[0]===255&&(b[1]&224)===224);
 if(ext==='wav')return ascii('RIFF')&&ascii('WAVE',8);
 if(ext==='ogg')return ascii('OggS');
 if(ext==='webm')return [26,69,223,163].every((x,i)=>b[i]===x);
 if(['mp4','m4a','mov'].includes(ext))return ascii('ftyp',4);
 if(['txt','csv'].includes(ext))return !b.includes(0);
 return false;
}
async function handleMediaUpload(request,env,user) {
 const fail=(status,code)=>err(request,env,status,code);
 if(!env.CLOUDINARY_API_KEY||!env.CLOUDINARY_API_SECRET)return fail(503,'media-not-configured');
 const token=request.headers.get('Authorization');
 let profile;
 try {
  const r=await fetch(`https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(user.sub)}`,{headers:{Authorization:token},signal:AbortSignal.timeout(10000)});
  if(!r.ok)return fail(r.status===404||r.status===403?403:503,r.status===404||r.status===403?'media-profile-required':'media-profile-unavailable');
  profile=(await r.json()).fields||{};
 }catch(_){return fail(503,'media-profile-unavailable');}
 if(profile.isBanned?.booleanValue||profile.isChatBanned?.booleanValue)return fail(403,'media-banned');
 const context=request.headers.get('X-Upload-Context')||'general';
 if(!['general','military','instructions'].includes(context))return fail(400,'media-context');
 if(context!=='general'&&user.sub!==env.OWNER_UID)return fail(403,'owner-only');
 let name;
 try{name=decodeURIComponent(request.headers.get('X-File-Name')||'');}catch(_){return fail(400,'media-filename');}
 if(!name||name.length>180||/[\x00-\x1f/\\]/.test(name))return fail(400,'media-filename');
 const ext=name.split('.').pop().toLowerCase(),spec=MEDIA_FORMATS[ext];
 if(!spec)return fail(415,'media-format');
 const type=(request.headers.get('Content-Type')||'').split(';')[0].toLowerCase();
 const aliases={'audio/x-wav':'audio/wav','application/x-zip-compressed':'application/zip','application/x-rar-compressed':'application/vnd.rar','video/webm':'audio/webm'};
 if(type!==spec[0]&&aliases[type]!==spec[0]&&type!=='application/octet-stream')return fail(415,'media-mime');
 const isVideo=['mp4','mov','webm'].includes(ext);
 if(context==='instructions'&&spec[1]!=='image')return fail(415,'media-image-only');
 const max=(isVideo?100:10)*1000*1000;
 const rawLength=request.headers.get('Content-Length');
 if(rawLength!==null&&(!/^\d+$/.test(rawLength)||Number(rawLength)>max||Number(rawLength)<1))return fail(413,'media-size');
 if(!request.body)return fail(400,'media-empty');
 const reader=request.body.getReader(); let first=new Uint8Array(16),sampled=0,total=0;const initial=[];
 const controller=new AbortController();
 const abort=()=>{controller.abort();reader.cancel().catch(()=>{});};
 request.signal?.addEventListener('abort',abort,{once:true});
 if(request.signal?.aborted)abort();
 const timeout=setTimeout(abort,120000);
 try {
 try {
  while(sampled<16){const p=await reader.read();if(p.done)break;total+=p.value.length;if(total>max){await reader.cancel();return fail(413,'media-size');}const n=Math.min(16-sampled,p.value.length);first.set(p.value.subarray(0,n),sampled);sampled+=n;initial.push(p.value);}
 }catch(_){return fail(400,'media-body');}
 if(controller.signal.aborted)return fail(408,'media-timeout');
 if(!sampled||!mediaMagic(ext,first.subarray(0,sampled))){await reader.cancel();return fail(415,'media-content');}
 const timestamp=String(Math.floor(Date.now()/1000)),folder='bliss/'+user.sub;
 const signInput=`folder=${folder}&timestamp=${timestamp}${env.CLOUDINARY_API_SECRET}`;
 const signature=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signInput)))].map(x=>x.toString(16).padStart(2,'0')).join('');
 const boundary='bliss-'+crypto.randomUUID(),enc=new TextEncoder();
 const fields={api_key:env.CLOUDINARY_API_KEY,timestamp,folder,signature};
 let head='';for(const [key,value]of Object.entries(fields))head+=`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`;
 head+=`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="upload.${ext}"\r\nContent-Type: ${spec[0]}\r\n\r\n`;
 let stage=0,sizeError=false;
 const stream=new ReadableStream({async pull(controller){try{if(stage===0){stage=1;controller.enqueue(enc.encode(head));for(const chunk of initial)controller.enqueue(chunk);initial.length=0;return;}const p=await reader.read();if(p.done){controller.enqueue(enc.encode(`\r\n--${boundary}--\r\n`));controller.close();return;}total+=p.value.length;if(total>max){sizeError=true;await reader.cancel();controller.error(Error('media-size'));return;}controller.enqueue(p.value);}catch(_){controller.error(Error('media-body'));}},cancel(){return reader.cancel();}});
 try {
  const r=await fetch(`https://api.cloudinary.com/v1_1/${MEDIA_CLOUD}/${spec[1]}/upload`,{method:'POST',headers:{'Content-Type':'multipart/form-data; boundary='+boundary},body:stream,duplex:'half',signal:controller.signal});
  if(sizeError)return fail(413,'media-size');
  if(!r.ok)return fail(502,'media-provider-rejected');
  const data=await r.json();
  if(typeof data.secure_url!=='string'||!data.secure_url.startsWith(`https://res.cloudinary.com/${MEDIA_CLOUD}/`))return fail(502,'media-provider-response');
  return new Response(JSON.stringify({secure_url:data.secure_url,public_id:data.public_id,resource_type:data.resource_type,bytes:data.bytes,format:data.format}),{headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...corsHeaders(request,env)}});
 }catch(_){return fail(sizeError?413:502,sizeError?'media-size':'media-upload-failed');}
 } finally{clearTimeout(timeout);request.signal?.removeEventListener('abort',abort);try{await reader.cancel();}catch(_){}}
}

/* باني لقطة بريق لعالم واحد: يجمع قوائم الكروت العامة عبر معالجات البوابة نفسها كمالك
   (صلاحية المالك تتجاوز العضوية — العالم الوحيد المضمون حاليًا is_4). يُستدعى مرة واحدة فقط
   عند بناء اللقطة (أول سؤال بعد إبطال أو انتهاء TTL) — صفر قراءات قاعدة بيانات وقت الأسئلة.
   يشمل كروت المحتوى العام فقط: لا درجات/حضور/مصروفات/مستندات (بيانات شخصية) ولا محتوى ملفات.
   عقد الكمال (B3): فشل أي كارت أو تجاوز مهلة البناء الكلية 12 ثانية يعيد نصًا فاضيًا —
   فلا تُنشر لقطة ناقصة ولا تمس لقطة صالحة سابقة. */
const AI_SNAPSHOT_CARDS=[
  ['lectures','lectures','المحاضرات',handleLectures],
  ['sheets','sheets','شيتاتي',handleSheets],
  ['exams','exams','الامتحانات',handleExams],
  ['sections','sections','السكاشن',handleSections],
  ['studyschedule','studySchedule','الجدول الدراسي',handleStudySchedule],
  ['news','news','أخبار المعهد',handleNews],
  ['military','military','الخدمة العسكرية',handleMilitary],
]; // [مفتاح المسار، مفتاح الفلاج في readFlags (قد يكون camelCase)، الاسم، المعالج] — B8: مسار studyschedule فلاجه studySchedule
const AI_SNAPSHOT_BUILD_DEADLINE_MS=12000; // مهلة البناء الكلية (B5): تُفرض قبل كل كارت وبعده وقبل النشر
const AI_SNAPSHOT_CARD_ITEMS=15;
const AI_SNAPSHOT_MAX_CHARS=5900; // أقل من حد الطبقة (6000) ليتسع وسم القص
async function buildAISnapshotWorld(env,world,flags){
  const started=Date.now();
  const owner={sub:env.OWNER_UID};
  const rpc=async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error('snapshot-backend');return r.data;};
  const parts=[];
  for(const [routeKey,flagKey,label,handler] of AI_SNAPSHOT_CARDS){
    if(!flags||flags[flagKey]!=='supabase')continue;
    const remain=AI_SNAPSHOT_BUILD_DEADLINE_MS-(Date.now()-started);
    if(remain<=0)return ''; // مهلة كلية: لا نشر لناقص
    let res;let timer;
    try{
      res=await Promise.race([
        handler(new Request('https://snapshot.internal/v1/'+routeKey+'/list?world='+encodeURIComponent(world)),env,owner,{enabled:true,rpc}),
        new Promise((_,bad)=>{timer=setTimeout(()=>bad(Error('snapshot-deadline')),remain);}),
      ]);
    }catch(_){return '';}
    finally{clearTimeout(timer);} // B13: مسح المؤقت دائمًا؛ إلغاء RPC نفسه غير مدعوم في المعالجات الحالية (موثق)
    if(Date.now()-started>AI_SNAPSHOT_BUILD_DEADLINE_MS)return ''; // فحص بعد المعالج
    if(!res||res.status!==200)return '';
    let j;try{j=await res.json();}catch(_){return '';}
    // B12: بنية غير صالحة = فشل بناء، لا كارت فاضي
    if(!j||typeof j!=='object'||!j.data||typeof j.data!=='object'||!Array.isArray(j.data.items))return '';
    const items=j.data.items;
    if(!items.length){parts.push('- '+label+': فاضي لسه.');continue;}
    const shown=items.slice(0,AI_SNAPSHOT_CARD_ITEMS);
    const lines=shown.map((it)=>{
      const p=it&&typeof it==='object'&&it.payload&&typeof it.payload==='object'?it.payload:it;
      const t=cleanSnapshotField(p.title||p.name||p.subject||p.kind||'');
      const d=cleanSnapshotField(p.date||p.day||p.time||'',24);
      return '  • '+(t||'(بلا عنوان)')+(d?' — '+d:'');
    });
    parts.push('- '+label+' ('+items.length+' إجماليًا'+(items.length>shown.length?'، المعروض أول '+shown.length+' فقط — القائمة غير مكتملة':'')+'):\n'+lines.join('\n'));
  }
  if(Date.now()-started>AI_SNAPSHOT_BUILD_DEADLINE_MS)return ''; // فحص أخير قبل النشر
  let text=parts.join('\n');
  if(text.length>AI_SNAPSHOT_MAX_CHARS)text=text.slice(0,AI_SNAPSHOT_MAX_CHARS)+'\n(اللقطة مقصوصة للاختصار — المحتوى غير مكتمل، راجع الكروت نفسها)';
  return text;
}
export {buildAISnapshotWorld}; // لاختبارات الانحدار

// إبطال لقطة بريق بعد أي تعديل ناجح على كارت عام (mutate) — بلا انتظار في مسار الرد
function aiInvalidateOnMutate(request,env,ctx,url,response){
  if(request.method!=='POST'||!/\/mutate$/.test(url.pathname)||!response||response.status>=300)return;
  const p=invalidateAllAISnapshots(env).catch(()=>{});
  if(ctx&&typeof ctx.waitUntil==='function')ctx.waitUntil(p);
}

export default {
  async scheduled(controller,env,ctx) {
    if(env.AUTHORITY_MODE!=='supabase')return;
    ctx.waitUntil(drainAuthority(env,{rpc:async(name,body)=>{
      const r=await sb(env,'/rpc/'+name,{method:'POST',body});
      if(!r.ok)throw Error('authority-drain-backend');return r.data;
    }}));
  },
  async fetch(request, env, ctx) {
    /* غلاف قياس فقط: نفس التنفيذ ونفس الرد، وبيتسجل المسار والحالة */
    let res;
    try { res = await this._handle(request, env, ctx); }
    catch (e) { recordRequest(_routeOf(request), 0); throw e; }
    recordRequest(_routeOf(request), res ? res.status : 0);
    return res;
  },
  async _handle(request, env, ctx) {
    const url = new URL(request.url);
    // 1) OPTIONS ← 204 للأصول المسموحة فقط
    if (request.method === "OPTIONS") {
      if (!originAllowed(request, env)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }
    // 2) رفض أصل غير مسموح (بلا رؤوس CORS)
    if (!originAllowed(request, env)) return err(request, env, 403, "origin-not-allowed");
    if (request.method !== "GET" && request.method !== "POST") return err(request, env, 405, "method-not-allowed");

    // 3) حد المرحلة الأولى بحسب IP قبل أي تحقق من التوكن (أفضل جهد)
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const isHealth = url.pathname === "/v1/health";
    if (!rateLimit("ip:" + ip + (isHealth ? ":h" : ""), isHealth ? 60 : 300))
      return err(request, env, 429, "rate-limited");

    // GET /v1/health — سطحي، بلا توكن ولا استعلام قاعدة
    if (isHealth) {
      /* الصحة تفضل كما هي للجميع. أرقام القياس تظهر فقط بتوكن مالك صالح،
         لأنها بيانات تشغيلية ومش بيانات مستخدم. */
      const healthData = { ok: true };
      const hm = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
      if (hm) {
        try {
          const hu = await verifyToken(hm[1], env.FIREBASE_PROJECT_ID);
          if (hu.sub === env.OWNER_UID) healthData.metrics = metricsSnapshot();
        } catch (_) { /* توكن غير صالح: صحة عادية بدون أرقام */ }
      }
      return ok(request, env, healthData, { complete: true, count: 0, generatedAt: Date.now() }, { "Cache-Control": "no-store" });
    }

    // تسجيل بريد بلا حساب Auth قبل الضغط على الرابط: مسارات عامة (بلا توكن) بحد معدل أضيق لكل IP
    if (url.pathname === "/v1/signup/start" || url.pathname === "/v1/signup/peek" || url.pathname === "/v1/signup/complete" || url.pathname === "/v1/signup/confirm" || url.pathname === "/v1/signup/status") {
      if (!rateLimit("su:" + ip + (url.pathname === "/v1/signup/status" ? ":st" : ""), url.pathname === "/v1/signup/start" ? 5 : url.pathname === "/v1/signup/status" ? 40 : 20)) return err(request, env, 429, "rate-limited");
      const response = await handleSignup(request, env, { ip, waitUntil: (p) => ctx.waitUntil(p), rpc: async (name, body) => {
        const r = await sb(env, "/rpc/" + name, { method: "POST", body });
        if (!r.ok) throw Error("signup-backend");
        return r.data;
      } });
      const headers = new Headers(response.headers); for (const [k, v] of Object.entries(corsHeaders(request, env))) headers.set(k, v);
      return new Response(response.body, { status: response.status, headers });
    }

    const ROUTES = {
      "GET /v1/sheets/list":1,"POST /v1/sheets/mutate":1,"POST /v1/sheets/completion":1,"POST /v1/sheets/completion-record":1,"GET /v1/sheets/badge":1,"POST /v1/sheets/read":1,
      "GET /v1/lectures/list":1,"POST /v1/lectures/mutate":1,"GET /v1/lectures/badge":1,"POST /v1/lectures/read":1,"GET /v1/lectures/prefs":1,"POST /v1/lectures/prefs":1,"GET /v1/lectures/notifications":1,"POST /v1/lectures/notifications":1,
      "GET /v1/exams/list":1,"POST /v1/exams/mutate":1,"GET /v1/exams/badge":1,"POST /v1/exams/read":1,"GET /v1/exams/prefs":1,"POST /v1/exams/prefs":1,"GET /v1/exams/notifications":1,"POST /v1/exams/notifications":1,
      "GET /v1/sections/list":1,"POST /v1/sections/mutate":1,"GET /v1/sections/badge":1,"POST /v1/sections/read":1,"GET /v1/sections/prefs":1,"POST /v1/sections/prefs":1,"GET /v1/sections/notifications":1,"POST /v1/sections/notifications":1,
      "GET /v1/studyschedule/list":1,"POST /v1/studyschedule/mutate":1,"GET /v1/studyschedule/badge":1,"POST /v1/studyschedule/read":1,
      "GET /v1/attendance/config":1,"POST /v1/attendance/mutate":1,"GET /v1/attendance/records":1,"POST /v1/attendance/record-save":1,"GET /v1/attendance/record-stats":1,"GET /v1/mydocs/list":1,"POST /v1/mydocs/mutate":1,"GET /v1/tuition/list":1,"POST /v1/tuition/mutate":1,"GET /v1/tuition/badge":1,"POST /v1/tuition/read":1,"GET /v1/military/list":1,"POST /v1/military/mutate":1,"GET /v1/military/badge":1,"POST /v1/military/read":1,
      "GET /v1/news/list":1,"POST /v1/news/mutate":1,"GET /v1/news/badge":1,"POST /v1/news/read":1,"GET /v1/news/prefs":1,"POST /v1/news/prefs":1,"GET /v1/news/notifications":1,"POST /v1/news/notifications":1,
      "GET /v1/notifications/feed":1,"POST /v1/notifications/mark":1,
      "GET /v1/authority":1,"POST /v1/authority":1,
      "GET /v1/content/instructions/badge":1,"POST /v1/content/instructions/read":1,"POST /v1/admin/content/instructions": 1, "POST /v1/media/upload": 1, "GET /v1/config": 1, "GET /v1/content/instructions": 1,
      "POST /v1/ai/chat": 1,
      "POST /v1/admin/sync/instructions": 1, "GET /v1/admin/reconcile/instructions": 1,
      "POST /v1/admin/reconcile/instructions/fix": 1, "GET /v1/admin/shadow/instructions": 1, "GET /v1/admin/mail-stats": 1,
    };
    const routeKey = request.method + " " + url.pathname;
    if (!ROUTES[routeKey]) {
      // محاولة إصلاح عبر GET مرفوضة صراحة (2.3ب): /fix موجود لكن POST فقط
      if (url.pathname === "/v1/admin/reconcile/instructions/fix") return err(request, env, 405, "method-not-allowed");
      return err(request, env, 404, "not-found");
    }
    // 4) التحقق من التوكن ثم حد المرحلة الثانية بحسب uid
    const m = /^Bearer (.+)$/.exec(request.headers.get("Authorization") || "");
    if (!m) return err(request, env, 401, "missing-token");
    let user;
    try { user = await verifyToken(m[1], env.FIREBASE_PROJECT_ID); }
    catch (_) { return err(request, env, 401, "invalid-token"); }
    if (!rateLimit("uid:" + user.sub, 120)) return err(request, env, 429, "rate-limited");

    if(url.pathname==='/v1/ai/chat'){
      const flags=await readFlags(env);
      const response=await handleAI(request,env,user,{enabled:flags.ai==='gateway',rateLimit,buildSnapshot:(world)=>buildAISnapshotWorld(env,world,flags)});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }

    if(url.pathname.startsWith('/v1/sheets/')){
      const response=await handleSheets(request,env,user,{enabled:(await readFlags(env)).sheets==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'sheets-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/lectures/')){
      const response=await handleLectures(request,env,user,{enabled:(await readFlags(env)).lectures==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'lectures-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/exams/')){
      const response=await handleExams(request,env,user,{enabled:(await readFlags(env)).exams==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'exams-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/sections/')){
      const response=await handleSections(request,env,user,{enabled:(await readFlags(env)).sections==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'sections-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/studyschedule/')){
      const response=await handleStudySchedule(request,env,user,{enabled:(await readFlags(env)).studySchedule==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'studyschedule-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/military/')){
      const response=await handleMilitary(request,env,user,{enabled:(await readFlags(env)).military==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'military-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/tuition/')){
      const response=await handleTuition(request,env,user,{enabled:(await readFlags(env)).tuition==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'tuition-backend');return r.data;}});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/attendance/')){
      const response=await handleAttendance(request,env,user,{enabled:(await readFlags(env)).attendance==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'attendance-backend');return r.data;}});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/mydocs/')){
      const response=await handleMyDocs(request,env,user,{enabled:(await readFlags(env)).mydocs==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body,timeoutMs:8000});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'mydocs-backend');return r.data;}});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/news/')){
      const response=await handleNews(request,env,user,{enabled:(await readFlags(env)).news==='supabase',rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'news-backend');return r.data;}});
      aiInvalidateOnMutate(request,env,ctx,url,response);
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname.startsWith('/v1/notifications/')){
      const response=await handleNotifications(request,env,user,{rpc:async(name,body)=>{const r=await sb(env,'/rpc/'+name,{method:'POST',body});if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'notifications-backend');return r.data;}});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);return new Response(response.body,{status:response.status,headers});
    }
    if(url.pathname==='/v1/authority') {
      const response=await handleAuthority(request,env,user,{rpc:async(name,body)=>{
        const r=await sb(env,'/rpc/'+name,{method:'POST',body});
        if(!r.ok)throw Error(typeof r.data?.message==='string'?r.data.message:'authority-backend');
        return r.data;
      }});
      const headers=new Headers(response.headers);for(const[k,v]of Object.entries(corsHeaders(request,env)))headers.set(k,v);
      return new Response(response.body,{status:response.status,headers});
    }

    // مسارات الإدارة: المالك فقط (uid الثابت، يطابق isOwner() في القواعد)
    const isAdmin = url.pathname.startsWith("/v1/admin/");
    if (isAdmin) {
      if (user.sub !== env.OWNER_UID) return err(request, env, 403, "owner-only");
      if (!rateLimit("adm:" + user.sub, 60)) return err(request, env, 429, "rate-limited");
      if ((await adminFrozen(env)) && ["POST /v1/admin/content/instructions",
          "POST /v1/admin/sync/instructions", "POST /v1/admin/reconcile/instructions/fix",
          "POST /v1/admin/content/instructions/apply-source"].includes(routeKey))
        return err(request, env, 410, "admin_frozen");
      if (routeKey === "POST /v1/admin/content/instructions/apply-source") return handleAdoptSource(request, env, user);
      if (routeKey === "POST /v1/admin/content/instructions") return handleAuthoritativeInstructionsWrite(request,env,user);
      if (url.pathname.includes("instructions") && ["supabase","supabase-owner"].includes((await readFlags(env)).instructions)) return err(request,env,410,"legacy-instructions-disabled");
      if (routeKey === "POST /v1/admin/sync/instructions") return handleSync(request, env, user);
      if (routeKey === "GET /v1/admin/reconcile/instructions") return handleReconcile(request, env, user);
      if (routeKey === "POST /v1/admin/reconcile/instructions/fix") return handleReconcileFix(request, env, user);
      if (routeKey === "GET /v1/admin/shadow/instructions") return handleShadow(request, env, user);
      if (routeKey === "GET /v1/admin/mail-stats") return ok(request, env, await handleMailStats(env), { complete: true, count: 0, generatedAt: Date.now() }, { "Cache-Control": "no-store" });
    }

    if(routeKey==='GET /v1/content/instructions/badge')return handleInstructionBadge(request,env,user,false);
    if(routeKey==='POST /v1/content/instructions/read')return handleInstructionBadge(request,env,user,true);
    if (routeKey === "POST /v1/media/upload") return handleMediaUpload(request, env, user);
    const cards = await readFlags(env);

    if (routeKey === "GET /v1/content/instructions") return handleInstructionsContent(request, env, user, cards);

    // GET /v1/config — كروت عامة: يكفي توكن صالح لأي مستخدم مسجل (يطابق allow read: if isSignedIn())
    // تدرّج 2.5: قيمة gateway-owner تظهر "gateway" للمالك و"shadow" لغيره (بلا تغيير كود بين الخطوتين 3 و4)
    const view = { ...cards };
    for (const k of CARD_KEYS) if (view[k] === OWNER_PREVIEW) view[k] = (user.sub === env.OWNER_UID) ? "gateway" : "shadow";
    if(view.instructions === "supabase-owner") view.instructions = user.sub === env.OWNER_UID ? "supabase" : "shadow";
    // ETag لحالة المجموعة + دعم If-None-Match ← 304 (لكل مستخدم: البصمة تشمل هوية المالك)
    const etag = '"cfg-' + (await sha256hex(JSON.stringify(view) + (user.sub === env.OWNER_UID ? ":o" : ""))).slice(0, 24) + '"';
    const cacheH = { "Cache-Control": "max-age=60", "ETag": etag };
    const inm = request.headers.get("If-None-Match");
    if (inm && inm.split(",").map(s => s.trim()).includes(etag))
      return new Response(null, { status: 304, headers: { ...corsHeaders(request, env), ...cacheH } });
    return ok(request, env, { cards: view }, { complete: true, count: CARD_KEYS.length, version: V, generatedAt: Date.now(), etag }, cacheH);
  },
};
