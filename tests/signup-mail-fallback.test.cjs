// قناة الإرسال: Brevo أولًا، وجيميل احتياطي تلقائي عند نفاد السقف اليومي أو أي فشل.
// العدّاد لكل قناة ولكل يوم UTC في KV، فمع أول رسالة بعد منتصف الليل يرجع Brevo لوحده.
const test = require('node:test'), assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const SA = JSON.stringify({ client_email: 'sa@x', private_key: pem });
const DAY = Date.UTC(2026, 11, 25, 12, 0, 0); // 2026-12-25T12:00Z
const CAP = 298;                              // سقف الإرسال من Brevo (سقف Brevo ٣٠٠، بنقف قبله بـ٢)

function kv(seed = {}) {
  const store = new Map(Object.entries(seed));
  return { store, get: async (k) => (store.has(k) ? store.get(k) : null), put: async (k, v) => { store.set(k, String(v)); } };
}
function mkEnv(over = {}) {
  return { FIREBASE_PROJECT_ID: 'p', SIGNUP_SA_KEY: SA,
    GMAIL_CLIENT_ID: 'c', GMAIL_CLIENT_SECRET: 's', GMAIL_REFRESH_TOKEN: 'r',
    BREVO_API_KEY: 'brevo-key', BREVO_SENDER: 'no-reply@bliss.dpdns.org',
    FLAGS: over.kv || kv(), ...(over.env || {}) };
}
function mkFetch({ brevoStatus = 201, gmailOk = true } = {}) {
  const log = { brevo: [], gmail: [], urls: [] };
  const f = async (url, opts = {}) => {
    const u = String(url); log.urls.push(u);
    if (u === 'https://api.brevo.com/v3/smtp/email') {
      log.brevo.push({ headers: opts.headers || {}, body: JSON.parse(opts.body) });
      return brevoStatus >= 200 && brevoStatus < 300
        ? Response.json({ messageId: '<x@brevo>' }, { status: 201 })
        : Response.json({ code: 'fail', message: 'no' }, { status: brevoStatus });
    }
    if (u === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 't' });
    if (u.includes('gmail.googleapis.com')) {
      if (!gmailOk) return new Response('{}', { status: 500 });
      log.gmail.push(JSON.parse(opts.body).raw); return Response.json({});
    }
    throw Error('unexpected ' + u);
  };
  return { f, log };
}
const mod = () => import('../worker/signup-routes.js');

test('Brevo is used first when configured, and Gmail is not touched', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv(); const { f, log } = mkFetch();
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'brevo', sentToday: 1 });
  assert.equal(log.brevo.length, 1); assert.equal(log.gmail.length, 0);
  assert.equal(log.brevo[0].headers['api-key'], 'brevo-key');
  assert.equal(log.brevo[0].body.to[0].email, 'a@b.com');
  assert.equal(log.brevo[0].body.sender.email, 'no-reply@bliss.dpdns.org');
  assert.equal(log.brevo[0].body.sender.name, 'منتدى الجامعة');
  assert.equal(env.FLAGS.store.get('mail:brevo:2026-12-25'), '1');
  assert.equal(env.FLAGS.store.has('mail:gmail:2026-12-25'), false);
});

test('a Brevo failure falls back to Gmail in the same send and pauses Brevo for 10 minutes', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv(); const { f, log } = mkFetch({ brevoStatus: 500 });
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'gmail', sentToday: 1 });
  assert.equal(log.brevo.length, 1); assert.equal(log.gmail.length, 1);
  assert.equal(env.FLAGS.store.get('mail:brevo:backoff'), '1');
  assert.equal(env.FLAGS.store.get('mail:gmail:2026-12-25'), '1');
  // والرسالة التالية لا تحاول Brevo أصلًا ما دام التوقف قائمًا
  const second = mkFetch();
  const r2 = await m.sendMail(env, second.f, 'c@d.com', 'https://s/#signup=y', DAY);
  assert.deepEqual(r2, { channel: 'gmail', sentToday: 2 });
  assert.equal(second.log.brevo.length, 0);
});

test('a Brevo rejection (400: bad sender/domain) also falls back to Gmail', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv(); const { f, log } = mkFetch({ brevoStatus: 400 });
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.equal(r.channel, 'gmail'); assert.equal(log.gmail.length, 1);
});

test('at the daily cap Gmail is used and Brevo is never called', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ kv: kv({ 'mail:brevo:2026-12-25': String(CAP) }) });
  const { f, log } = mkFetch();
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'gmail', sentToday: 1 });
  assert.equal(log.brevo.length, 0); assert.equal(log.gmail.length, 1);
});

test('one below the cap still goes through Brevo', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ kv: kv({ 'mail:brevo:2026-12-25': String(CAP - 1) }) });
  const { f, log } = mkFetch();
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'brevo', sentToday: CAP });
  assert.equal(log.gmail.length, 0);
});

test('٢٩٨ هي الحد: الرسالة ٢٩٨ تخرج من Brevo، واللي بعدها تروح جيميل فورًا بلا طابور', async () => {
  const m = await mod(); m._clearTokenCache();
  // عند ٢٩٧: الرسالة دي هي رقم ٢٩٨ وتخرج من Brevo
  const env = mkEnv({ kv: kv({ 'mail:brevo:2026-12-25': '297' }) });
  const first = mkFetch();
  const r1 = await m.sendMail(env, first.f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r1, { channel: 'brevo', sentToday: 298 });
  assert.equal(first.log.brevo.length, 1); assert.equal(first.log.gmail.length, 0);
  assert.equal(env.FLAGS.store.get('mail:brevo:2026-12-25'), '298');
  // والرسالة اللي بعدها (العدّاد بقى ٢٩٨) تروح جيميل في نفس الطلب، وBrevo مايتنادىش خالص
  const second = mkFetch();
  const r2 = await m.sendMail(env, second.f, 'c@d.com', 'https://s/#signup=y', DAY);
  assert.deepEqual(r2, { channel: 'gmail', sentToday: 1 });
  assert.equal(second.log.brevo.length, 0); assert.equal(second.log.gmail.length, 1);
  assert.equal(env.FLAGS.store.get('mail:brevo:2026-12-25'), '298');
  assert.equal(env.FLAGS.store.get('mail:gmail:2026-12-25'), '1');
});

test('BREVO_DAILY_CAP يقلّل السقف لو حبيت، ومايقدرش يعدّي ٢٩٨', async () => {
  const m = await mod(); m._clearTokenCache();
  const low = await m.mailState(mkEnv({ env: { BREVO_DAILY_CAP: '120' } }), DAY);
  assert.equal(low.cap, 120);
  const high = await m.mailState(mkEnv({ env: { BREVO_DAILY_CAP: '500' } }), DAY);
  assert.equal(high.cap, 298);
  const dflt = await m.mailState(mkEnv(), DAY);
  assert.equal(dflt.cap, 298);
});

test('a new UTC day returns to Brevo on its own (yesterday full, today empty)', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ kv: kv({ 'mail:brevo:2026-12-24': String(CAP), 'mail:gmail:2026-12-24': '7' }) });
  const { f, log } = mkFetch();
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'brevo', sentToday: 1 });
  assert.equal(log.brevo.length, 1);
  const st = await m.mailState(env, DAY);
  assert.deepEqual({ day: st.day, brevo: st.brevo, gmail: st.gmail }, { day: '2026-12-25', brevo: 1, gmail: 0 });
});

test('without Brevo settings the mail goes through Gmail and Brevo is never called', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ env: { BREVO_API_KEY: '', BREVO_SENDER: '' } }); const { f, log } = mkFetch();
  const r = await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  assert.deepEqual(r, { channel: 'gmail', sentToday: 1 });
  assert.equal(log.brevo.length, 0); assert.equal(log.urls.filter(u => u.includes('brevo')).length, 0);
});

test('both channels carry the same subject, text and html', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv(); const { f, log } = mkFetch();
  await m.sendMail(env, f, 'a@b.com', 'https://s/#signup=x', DAY);
  const c = m.buildContent('a@b.com', 'https://s/#signup=x');
  assert.equal(log.brevo[0].body.subject, c.subject);
  assert.equal(log.brevo[0].body.textContent, c.text);
  assert.equal(log.brevo[0].body.htmlContent, c.html);
  assert.match(c.text, /https:\/\/s\/#signup=x/);
  // ونفس النص داخل رسالة جيميل (MIME) عند استخدام القناة الاحتياطية
  const g = mkFetch({ brevoStatus: 500 }); const env2 = mkEnv();
  await m.sendMail(env2, g.f, 'a@b.com', 'https://s/#signup=x', DAY);
  const mime = Buffer.from(g.log.gmail[0], 'base64url').toString();
  const textPart = Buffer.from(mime.split('base64\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString();
  assert.equal(textPart, c.text);
});

test('handleMailStats reports today counts per channel and whether Brevo is configured/paused', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ kv: kv({ 'mail:brevo:2026-12-25': '4', 'mail:gmail:2026-12-25': '2', 'mail:brevo:backoff': '1' }) });
  const st = await m.handleMailStats(env, DAY);
  assert.deepEqual(st, { day: '2026-12-25', brevo: 4, gmail: 2, cap: CAP, brevoConfigured: true, gmailConfigured: true, brevoPaused: true });
});

test('start sends through Brevo, activates the row, and records the channel and running count', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv();
  const rpcCalls = [];
  const { f, log } = mkFetch();
  const fWithLookup = async (url, opts) => {
    const u = String(url);
    if (u.endsWith('/accounts:lookup')) return Response.json({});
    return f(url, opts);
  };
  const rpc = async (name, body) => { rpcCalls.push([name, body]); return { ok: true }; };
  const req = new Request('https://w.example/v1/signup/start', { method: 'POST', body: JSON.stringify({ email: 'a@b.com' }) });
  const res = await m.handleSignup(req, env, { rpc, fetch: fWithLookup, ip: '1.2.3.4' });
  assert.equal(res.status, 200);
  assert.equal(log.brevo.length, 1); assert.equal(log.gmail.length, 0);
  const names = rpcCalls.map(c => c[0]);
  assert.deepEqual(names, ['signup_start', 'signup_diag', 'signup_activate']);
  assert.deepEqual(rpcCalls[1][1], { p_outcome: 'mail-sent', p_detail: 'brevo:1' });
  assert.equal(env.FLAGS.store.get('mail:brevo:' + new Date().toISOString().slice(0, 10)), '1');
});

test('start answers 503 when neither channel is configured', async () => {
  const m = await mod(); m._clearTokenCache();
  const env = mkEnv({ env: { BREVO_API_KEY: '', BREVO_SENDER: '', GMAIL_REFRESH_TOKEN: '', GMAIL_CLIENT_ID: '', GMAIL_CLIENT_SECRET: '' } });
  const { f } = mkFetch();
  const req = new Request('https://w.example/v1/signup/start', { method: 'POST', body: JSON.stringify({ email: 'a@b.com' }) });
  const res = await m.handleSignup(req, env, { rpc: async () => ({ ok: true }), fetch: f, ip: '1.2.3.4' });
  assert.equal(res.status, 503);
});
