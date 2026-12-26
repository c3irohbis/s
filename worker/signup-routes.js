// Email sign-up without a Firebase Auth account until the emailed link is used.
// start: validate + rate limit + store token hash + send one fixed Arabic email (recipient = the typed address only).
// peek/complete: the link token is single use; the password is set only at complete and is never stored.
const LINK_BASE_DEFAULT = 'https://c3irohbis.github.io/s/';
const SENDER_NAME = 'منتدى الجامعة';
const SUBJECT = 'رابط تأكيد بريدك في منتدى الجامعة';
/* صورة الهيدر: شعار الموقع نفسه على نفس الدومين، صغيرة وثابتة (بدون أي تتبع) */
const BRAND_IMG = 'https://c3irohbis.github.io/s/images/email-banner.jpg';
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (bytes) => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha256hex = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
export const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const validEmail = (e) => typeof e === 'string' && e.length <= 254 && EMAIL_RE.test(e);
export const validHex64 = (t) => typeof t === 'string' && /^[0-9a-f]{64}$/.test(t);
export const validToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);

const safeBase = (b) => (typeof b === 'string' && /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_.\/-]*$/.test(b)) ? b : LINK_BASE_DEFAULT;
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

async function readJson(request) {
  const len = request.headers.get('Content-Length');
  if (len && Number(len) > 2048) throw Error('body-limit');
  const reader = request.body && request.body.getReader();
  if (!reader) throw Error('invalid');
  const parts = []; let size = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    size += r.value.length;
    if (size > 2048) { await reader.cancel().catch(() => {}); throw Error('body-limit'); }
    parts.push(r.value);
  }
  const bytes = new Uint8Array(size); let at = 0; for (const p of parts) { bytes.set(p, at); at += p.length; }
  const v = JSON.parse(new TextDecoder().decode(bytes));
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('invalid');
  return v;
}

const tcache = new Map();
const withTimeout = (f) => (u, o) => f(u, { ...(o || {}), signal: AbortSignal.timeout(10000) });
async function cached(key, make) {
  const c = tcache.get(key);
  if (c && c.until > Date.now()) return c.token;
  const t = await make();
  tcache.set(key, { token: t, until: Date.now() + 45 * 60 * 1000 });
  return t;
}
export const _clearTokenCache = () => tcache.clear();
async function googleToken(env, f, scope) {
  return cached('sa:' + scope, () => googleTokenFresh(env, f, scope));
}
async function googleTokenFresh(env, f, scope) {
  const sa = JSON.parse(env.SIGNUP_SA_KEY);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64url(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))) + '.' + b64url(enc.encode(JSON.stringify({ iss: sa.client_email, scope, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3000 })));
  const pem = sa.private_key.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const key = await crypto.subtle.importKey('pkcs8', Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + b64url(sig) }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Error('auth-token');
  return j.access_token;
}

async function gmailToken(env, f) {
  return cached('gmail', () => gmailTokenFresh(env, f));
}
async function gmailTokenFresh(env, f) {
  const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET, refresh_token: env.GMAIL_REFRESH_TOKEN }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw Error('mail-token');
  return j.access_token;
}

const mimeWord = (s) => '=?UTF-8?B?' + btoa(String.fromCharCode(...enc.encode(s))) + '?=';
const b64lines = (s) => btoa(String.fromCharCode(...enc.encode(s))).replace(/.{1,76}/g, '$&\r\n');
const escHtml = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// نص الرسالة الواحد الذي تستخدمه كلتا القناتين: Brevo (HTML + نص) وجيميل (MIME).
export function buildContent(to, link) {
  const text = [
    'مرحبًا،', '',
    'وصلنا طلب لإنشاء حساب في منتدى الجامعة بهذا البريد الإلكتروني (' + to + ').', '',
    'لتأكيد بريدك وإكمال إنشاء الحساب، افتح هذا الرابط، ثم ارجع للمتصفح اللي بدأت منه التسجيل:', link, '',
    'الرابط صالح لمدة 30 دقيقة ويُستخدم مرة واحدة فقط.', '',
    'إذا لم تطلب إنشاء حساب، تجاهل هذه الرسالة. لن يُنشأ أي حساب ولن يُحفظ أي شيء، ويُحذف الطلب تلقائيًا.', '',
    'منتدى الجامعة'].join('\r\n');
  const html = '<!DOCTYPE html><html lang="ar" dir="rtl"><body style="margin:0;padding:16px;background:#ffffff"><div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:15px;line-height:1.9;color:#222;max-width:520px">'
    + '<div style="background:#f7f1e1;border-radius:12px;padding:0;margin:0 0 16px;text-align:center;overflow:hidden;line-height:0">'
    + '<img src="' + BRAND_IMG + '" alt="منتدى الجامعة" width="520" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:12px">'
    + '</div>'
    + '<p>مرحبًا،</p>'
    + '<p>وصلنا طلب لإنشاء حساب في منتدى الجامعة بهذا البريد الإلكتروني (<span dir="ltr">' + escHtml(to) + '</span>).</p>'
    + '<p>لتأكيد بريدك وإكمال إنشاء الحساب، اضغط على الزر، ثم ارجع للمتصفح اللي بدأت منه التسجيل:</p>'
    + '<p><a href="' + escHtml(link) + '" style="background:#2563eb;color:#ffffff;padding:10px 22px;border-radius:8px;text-decoration:none;display:inline-block">إكمال إنشاء الحساب</a></p>'
    + '<p style="color:#555;font-size:13px">أو انسخ هذا الرابط في المتصفح:<br><a href="' + escHtml(link) + '" dir="ltr" style="color:#555;word-break:break-all">' + escHtml(link) + '</a></p>'
    + '<p style="color:#555;font-size:13px">الرابط صالح لمدة 30 دقيقة ويُستخدم مرة واحدة فقط.<br>إذا لم تطلب إنشاء حساب، تجاهل هذه الرسالة. لن يُنشأ أي حساب ولن يُحفظ أي شيء، ويُحذف الطلب تلقائيًا.</p>'
    + '<p style="color:#555;font-size:13px">منتدى الجامعة</p></div></body></html>';
  return { subject: SUBJECT, text, html };
}

export function buildMessage(to, link, fromAddr) {
  const { subject, text, html } = buildContent(to, link);
  const bnd = 'b_' + b64url(crypto.getRandomValues(new Uint8Array(12)));
  return [
    'From: ' + mimeWord(SENDER_NAME) + ' <' + fromAddr + '>', 'To: ' + to, 'Reply-To: ' + fromAddr, 'Subject: ' + mimeWord(subject),
    'Auto-Submitted: auto-generated', 'X-Auto-Response-Suppress: All', 'Content-Language: ar', 'MIME-Version: 1.0',
    'Content-Type: multipart/alternative; boundary="' + bnd + '"', '',
    '--' + bnd, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(text),
    '--' + bnd, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64lines(html),
    '--' + bnd + '--', ''].join('\r\n');
}

/* ── قناة الإرسال: Brevo أولًا (سقفه ٣٠٠ رسالة/يوم في الخطة المجانية)، وجيميل احتياطي تلقائي ──
   بنبعت من Brevo لحد ٢٩٨ رسالة في اليوم، وأي رسالة بعد كده تخرج من جيميل في نفس الطلب فورًا.
   السبب: Brevo بعد سقفه بيدخل الرسالة طابور ويعيد إرسالها تاني يوم، ورابط التحقق صلاحيته ٣٠ دقيقة بس.
   لا شيء من هذا في الكود: BREVO_API_KEY و BREVO_SENDER (و BREVO_DAILY_CAP اختياري) في الـ Worker فقط.
   العدّاد لكل قناة ولكل يوم UTC في KV، فمع أول رسالة بعد منتصف الليل يرجع Brevo لوحده بلا أي تدخل. */
const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const BREVO_DAILY_CAP_DEFAULT = 300;   // سقف Brevo المجاني الفعلي
const BREVO_SEND_LIMIT = 298;          // بنوقف Brevo عند ٢٩٨ رسالة، فما نوصلش لسقفه أصلًا (هامش ٢ رسالة)
const BREVO_BACKOFF_S = 600;   // بعد أي فشل: نتجاهل Brevo ١٠ دقائق ثم نحاول تلقائيًا من جديد
const DAY_TTL_S = 172800;

const utcDay = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);
const mailKey = (name, day) => 'mail:' + name + ':' + day;

async function kvRead(env, key) { try { return env.FLAGS ? await env.FLAGS.get(key) : null; } catch (_) { return null; } }
async function kvWrite(env, key, value, ttl) { try { if (env.FLAGS) await env.FLAGS.put(key, String(value), { expirationTtl: ttl }); } catch (_) {} }

export const brevoReady = (env) => !!(env && env.BREVO_API_KEY && env.BREVO_SENDER);
export const gmailReady = (env) => !!(env && env.GMAIL_REFRESH_TOKEN && env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET);

// حالة اليوم: عدّاد كل قناة + هل Brevo متوقف مؤقتًا. قراءة فقط.
export async function mailState(env, now = Date.now()) {
  const day = utcDay(now);
  const [b, g, backoff] = await Promise.all([
    kvRead(env, mailKey('brevo', day)), kvRead(env, mailKey('gmail', day)), kvRead(env, 'mail:brevo:backoff')]);
  const rawCap = Number(env.BREVO_DAILY_CAP || BREVO_DAILY_CAP_DEFAULT);
  const brevoCap = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : BREVO_DAILY_CAP_DEFAULT;
  const cap = Math.max(0, Math.min(brevoCap, BREVO_SEND_LIMIT));
  return { day, brevo: Number(b) || 0, gmail: Number(g) || 0, backoff: !!backoff, cap };
}

async function sendViaBrevo(env, f, to, link) {
  const c = buildContent(to, link);
  const r = await f(BREVO_ENDPOINT, {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: SENDER_NAME, email: env.BREVO_SENDER },
      to: [{ email: to }],
      replyTo: { email: env.BREVO_SENDER },
      subject: c.subject,
      htmlContent: c.html,
      textContent: c.text,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-Auto-Response-Suppress': 'All', 'Content-Language': 'ar' },
      tags: ['signup-link'],
    }),
  });
  if (!r.ok) throw Error('brevo-send');
}

async function sendViaGmail(env, f, to, link) {
  const token = await gmailToken(env, f);
  const raw = b64url(enc.encode(buildMessage(to, link, env.SIGNUP_SENDER || 'cairohbis@gmail.com')));
  const r = await f('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) });
  if (!r.ok) throw Error('mail-send');
}

// هل نقدر نبعت الآن؟ Brevo متاح وليس مستنفدًا/متوقفًا، وإلا جيميل جاهز.
async function canSend(env, f) {
  const st = await mailState(env);
  if (brevoReady(env) && !st.backoff && st.brevo < st.cap) return true;
  if (!gmailReady(env)) return false;
  try { await gmailToken(env, f); return true; } catch (_) { return false; }
}

// Brevo أولًا، وأي فشل أو استنفاد للسقف ← جيميل في نفس الطلب، بلا تدخل.
export async function sendMail(env, f, to, link, now = Date.now()) {
  const st = await mailState(env, now);
  if (brevoReady(env) && !st.backoff && st.brevo < st.cap) {
    try {
      await sendViaBrevo(env, f, to, link);
      await kvWrite(env, mailKey('brevo', st.day), st.brevo + 1, DAY_TTL_S);
      return { channel: 'brevo', sentToday: st.brevo + 1 };
    } catch (_) {
      await kvWrite(env, 'mail:brevo:backoff', '1', BREVO_BACKOFF_S);
    }
  }
  await sendViaGmail(env, f, to, link);
  await kvWrite(env, mailKey('gmail', st.day), st.gmail + 1, DAY_TTL_S);
  return { channel: 'gmail', sentToday: st.gmail + 1 };
}

// سجل بسيط للمالك: كام رسالة اتبعتت النهارده وعلى أي قناة.
export async function handleMailStats(env, now = Date.now()) {
  const st = await mailState(env, now);
  return { day: st.day, brevo: st.brevo, gmail: st.gmail, cap: st.cap,
    brevoConfigured: brevoReady(env), gmailConfigured: gmailReady(env), brevoPaused: st.backoff };
}

async function authLookup(env, f, email) {
  const t = await googleToken(env, f, 'https://www.googleapis.com/auth/identitytoolkit');
  const r = await f('https://identitytoolkit.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/accounts:lookup', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: [email] }) });
  if (!r.ok) throw Error('auth-lookup');
  const j = await r.json().catch(() => ({}));
  const u = Array.isArray(j.users) && j.users[0];
  return u ? { uid: u.localId, verified: u.emailVerified === true, passwordOnly: Array.isArray(u.providerUserInfo) && u.providerUserInfo.every(p => p.providerId === 'password') } : null;
}

async function authCreate(env, f, email, password) {
  const t = await googleToken(env, f, 'https://www.googleapis.com/auth/identitytoolkit');
  const r = await f('https://identitytoolkit.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/accounts', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, emailVerified: true }) });
  if (r.ok) return 'ok';
  const j = await r.json().catch(() => ({}));
  const m = String(j && j.error && j.error.message || '');
  if (/EMAIL_EXISTS/.test(m)) return 'exists';
  if (/WEAK_PASSWORD|INVALID_PASSWORD/.test(m)) return 'weak';
  throw Error('auth-create');
}

async function authTakeover(env, f, uid, password) {
  const t = await googleToken(env, f, 'https://www.googleapis.com/auth/identitytoolkit');
  const r = await f('https://identitytoolkit.googleapis.com/v1/projects/' + env.FIREBASE_PROJECT_ID + '/accounts:update', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid, password, emailVerified: true, validSince: String(Math.floor(Date.now() / 1000)) }) });
  if (!r.ok) throw Error('auth-update');
}

// Bot check switch: Turnstile is OFF by the owner's decision when false; the per-email/IP/global limits still apply.
let BOT_CHECK = false;
export function _setBotCheck(v) { BOT_CHECK = !!v; }
export async function handleSignup(request, env, { rpc, fetch: rawFetch = fetch, ip = '', waitUntil }) {
  const f = withTimeout(rawFetch);
  if (request.method !== 'POST') return reply(405, { error: 'method' });
  const route = new URL(request.url).pathname;
  let body;
  try { body = await readJson(request); } catch (_) { return reply(400, { error: 'invalid' }); }
  if (!env.SIGNUP_SA_KEY || (!brevoReady(env) && !gmailReady(env))) return reply(503, { error: 'unavailable' });
  try {
    if (route === '/v1/signup/start') {
      const email = normEmail(body.email);
      if (!validEmail(email)) return reply(400, { error: 'invalid-email' });
      const diag = (o, d) => { try { const p = rpc('signup_diag', { p_outcome: o, p_detail: d || '' }).catch(() => {}); if (waitUntil) waitUntil(p); } catch (_) {} };
      // Bot check (Cloudflare Turnstile), fail-closed once configured. Runs before any quota is spent.
      if (BOT_CHECK) {
        if (!env.TURNSTILE_SECRET) return reply(503, { error: 'unavailable' });
        const tk = typeof body.ts === 'string' ? body.ts : '';
        if (!tk || tk.length > 2048) { diag('no-token', typeof body.ce === 'string' && /^[A-Za-z0-9_-]{1,24}$/.test(body.ce) ? body.ce : ''); return reply(400, { error: 'captcha' }); }
        let ok = false;
        try {
          const vr = await f('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: tk, remoteip: ip || undefined }) });
          const vj = await vr.json(); ok = !!(vj && vj.success === true && vj.hostname === 'c3irohbis.github.io'); if (!ok) diag('bad-token', (vj && Array.isArray(vj['error-codes']) ? vj['error-codes'].join(',') : '') + (vj && vj.success && vj.hostname !== 'c3irohbis.github.io' ? ' host-mismatch' : ''));
        } catch (_) { return reply(503, { error: 'unavailable' }); }
        if (!ok) return reply(400, { error: 'captcha' });
      }
      if (BOT_CHECK) diag('token-ok', '');
      // System-level check first (same for every address): can we send mail at all?
      if (!(await canSend(env, f))) return reply(503, { error: 'send-failed' });
      const raw = crypto.getRandomValues(new Uint8Array(32)); const token = b64url(raw);
      const hash = await sha256hex(token);
      // Durable quotas run before any account lookup, so every address gets the same answer.
      const ph = validHex64(body.ph) ? body.ph : '';   // sha256 of a random handle kept in the starting browser's memory (never the handle itself)
      const s = await rpc('signup_start', { p_email: email, p_hash: hash, p_ip: ip ? (await sha256hex('ip:' + ip)).slice(0, 32) : '', p_ttl: 1800, ...(ph ? { p_poll: ph } : {}) });
      if (s && s.error === 'cooldown') return reply(429, { error: 'cooldown' });
      if (s && (s.error === 'limit' || s.error === 'busy')) return reply(429, { error: 'rate-limited' });
      if (!s || !s.ok) return reply(503, { error: 'unavailable' });
      const base = safeBase(env.SIGNUP_LINK_BASE);
      const work = (async () => {
        try {
          const u = await authLookup(env, f, email);
          // A verified (or social) account exists: send nothing. An unverified password-only squat is not a reason to block the real owner.
          if (u && (u.verified || !u.passwordOnly)) { if (!ph) await rpc('signup_finish', { p_hash: hash }); return; }   // with a handle the row just expires, so the poll answer does not reveal a registered address
          const sent = await sendMail(env, f, email, base + '#signup=' + token);
          diag('mail-sent', sent.channel + ':' + sent.sentToday);
          await rpc('signup_activate', { p_hash: hash });
        } catch (_) { await rpc('signup_finish', { p_hash: hash }).catch(() => {}); }
      })();
      if (typeof waitUntil === 'function') waitUntil(work); else await work;
      return reply(200, { ok: true });
    }
    if (route === '/v1/signup/confirm') {
      // The emailed link was opened (any browser): mark the row confirmed. Does not create anything and does not consume the link.
      if (!validToken(body.token)) return reply(400, { error: 'invalid-link' });
      const c = await rpc('signup_confirm', { p_hash: await sha256hex(body.token) });
      return c && c.ok ? reply(200, { ok: true, poll: c.poll === true }) : reply(400, { error: 'invalid-link' });
    }
    if (route === '/v1/signup/status') {
      // The starting browser asks, with its secret handle, whether its link was opened.
      if (!validToken(body.handle)) return reply(400, { error: 'invalid-link' });
      const st = await rpc('signup_status', { p_poll: await sha256hex(body.handle) });
      const state = st && (st.state === 'pending' || st.state === 'confirmed') ? st.state : 'invalid';
      return reply(200, { ok: true, state });
    }
    if (route === '/v1/signup/peek') {
      if (!validToken(body.token)) return reply(400, { error: 'invalid-link' });
      const p = await rpc('signup_peek', { p_hash: await sha256hex(body.token) });
      return p && p.email ? reply(200, { ok: true, email: p.email }) : reply(400, { error: 'invalid-link' });
    }
    if (route === '/v1/signup/complete') {
      // Two ways in: the emailed token (password page, works from any browser) or the starting browser's handle (only after the link confirmed the row).
      const byHandle = body.handle !== undefined;
      if (byHandle ? !validToken(body.handle) : !validToken(body.token)) return reply(400, { error: 'invalid-link' });
      const pw = body.password;
      if (typeof pw !== 'string' || pw.length < 6 || pw.length > 128) return reply(400, { error: 'weak-password' });
      let hash;
      const c = byHandle ? await rpc('signup_consume_poll', { p_poll: await sha256hex(body.handle) }) : await rpc('signup_consume', { p_hash: hash = await sha256hex(body.token) });
      if (!c || !c.email) return reply(400, { error: 'invalid-link' });
      if (byHandle) hash = c.hash;
      if (!validHex64(hash)) return reply(503, { error: 'unavailable' });
      let r;
      try { r = await authCreate(env, f, c.email, pw); }
      catch (_) {
        // Ambiguous outcome: never blindly restore. Check what exists.
        let u;
        try { u = await authLookup(env, f, c.email); } catch (_2) { return reply(503, { error: 'unavailable' }); }
        if (u) {
          await rpc('signup_finish', { p_hash: hash }).catch(() => {});
          // A verified password-only account that appeared during our ambiguous create is most likely ours (response lost): report ok; the client sign-in with the chosen password settles it.
          if (u.verified && u.passwordOnly) return reply(200, { ok: true, email: c.email });
          return reply(409, { error: 'exists' });
        }
        await rpc('signup_restore', { p_hash: hash }).catch(() => {});
        return reply(503, { error: 'unavailable' });
      }
      if (r === 'weak') { await rpc('signup_restore', { p_hash: hash }).catch(() => {}); return reply(400, { error: 'weak-password' }); }
      if (r === 'exists') {
        // Only an unverified password-only account (pre-registered squat) is taken over: the link proves mailbox ownership.
        let u;
        try { u = await authLookup(env, f, c.email); } catch (_) { return reply(503, { error: 'unavailable' }); }
        if (u && !u.verified && u.passwordOnly) {
          try { await authTakeover(env, f, u.uid, pw); }
          catch (_) { await rpc('signup_restore', { p_hash: hash }).catch(() => {}); return reply(503, { error: 'unavailable' }); }
          await rpc('signup_finish', { p_hash: hash }).catch(() => {});
          return reply(200, { ok: true, email: c.email });
        }
        await rpc('signup_finish', { p_hash: hash }).catch(() => {});
        return reply(409, { error: 'exists' });
      }
      await rpc('signup_finish', { p_hash: hash }).catch(() => {});
      return reply(200, { ok: true, email: c.email });
    }
    return reply(404, { error: 'not-found' });
  } catch (_) { return reply(503, { error: 'unavailable' }); }
}
