/* سجل القياس (بند ١): عدّادات الـ Worker وعدّادات العميل.
   الاختبارات دي بتتحقق من العدّ فقط — مفيش أي تغيير سلوك متوقع. */
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const root=path.join(__dirname,'..');

/* ── 1) worker/metrics.js ── */
function loadMetrics(now){
  const code=fs.readFileSync(path.join(root,'worker/metrics.js'),'utf8').replace(/export /g,'');
  const ctx={Date:now?{now}:Date,Object,Array,String,Number,Math};
  vm.createContext(ctx);vm.runInContext(code,ctx);return ctx;
}

test('worker metrics: كل بُعد بيتسجل لوحده ومفيش مجموع واحد',()=>{
  const m=loadMetrics();
  m.recordRequest('GET /v1/news/list',200);
  m.recordRequest('GET /v1/news/list',200);
  m.recordRequest('POST /v1/news/mutate',409);
  m.recordSupabase('/rpc/news_list',true,[{a:1},{a:2},{a:3}]);
  m.recordSupabase('/rpc/news_mutate',false,{error:'x'});
  m.recordSupabase('/instructions?select=*',true,[{k:1}]);
  m.recordKv('read','flags');
  m.recordKv('read','flags');
  m.recordKv('write','ai:snapgen');
  m.recordCache('hit');m.recordCache('miss');m.recordCache('notModified');m.recordCache('put');
  const s=m.metricsSnapshot();
  assert.equal(s.requests.total,3);
  assert.equal(s.requests.byRoute['GET /v1/news/list'],2);
  assert.equal(s.requests.byStatus['200'],2);
  assert.equal(s.requests.byStatus['409'],1);
  assert.equal(s.supabase.calls,3);
  assert.equal(s.supabase.rows,5);              // 3 صفوف + 1 كائن + 1 صف
  assert.equal(s.supabase.failures,1);
  assert.equal(s.supabase.byRpc['news_list'],1);
  assert.equal(s.supabase.byRpc['news_mutate'],1);
  assert.equal(s.supabase.byRpc['instructions'],1);
  assert.equal(s.kv.reads,2);
  assert.equal(s.kv.writes,1);
  assert.equal(s.cache.hit,1);
  assert.equal(s.cache.miss,1);
  assert.equal(s.cache.notModified,1);
  assert.equal(s.cache.put,1);
  // مفيش رقم مجمّع اسمه استهلاك أو توفير
  const flat=JSON.stringify(s).toLowerCase();
  for(const forbidden of ['consumption','saving','totalreads','combined']) assert.ok(!flat.includes(forbidden),forbidden);
  assert.equal(s.scope,'per-isolate');
  assert.equal(s.persisted,false);
});

test('worker metrics: تجميع الدقيقة بيتحرك بعد 60 ثانية ومش بيصفّر الإجمالي',()=>{
  let t=1000;const m=loadMetrics(()=>t);
  m.recordRequest('GET /v1/health',200);
  t+=61000;
  m.recordRequest('GET /v1/health',200);
  const s=m.metricsSnapshot();
  assert.equal(s.requests.total,2);
  assert.ok(s.lastMinute,'آخر دقيقة مكتملة لازم تكون موجودة');
  assert.equal(s.lastMinute.requests,1);
  assert.equal(s.currentMinute.requests,1);
});

/* ── 2) ربط الـ Worker بالعدّادات ── */
test('bliss-gateway: العدّادات موصولة في المسارات الصح',()=>{
  const g=fs.readFileSync(path.join(root,'worker/bliss-gateway.js'),'utf8');
  assert.match(g,/import \{recordRequest,recordSupabase,recordKv,recordCache,metricsSnapshot\} from '\.\/metrics\.js';/);
  assert.match(g,/recordSupabase\(path, r\.ok, data\)/);
  assert.match(g,/recordSupabase\(path, false, null\)/);
  assert.match(g,/recordKv\("read", "flags"\)/);
  assert.match(g,/recordCache\(cached \? "hit" : "miss"\)/);
  assert.match(g,/recordCache\("notModified"\)/);
  assert.match(g,/recordCache\("put"\)/);
  assert.match(g,/recordRequest\(_routeOf\(request\), res \? res\.status : 0\)/);
  // الصحة: الأرقام للمالك فقط، وبتوكن متحقق منه
  assert.match(g,/if \(hu\.sub === env\.OWNER_UID\) healthData\.metrics = metricsSnapshot\(\);/);
  assert.match(g,/const healthData = \{ ok: true \};/);
});

test('bliss-gateway: مفيش تخزين ولا سر جديد للقياس',()=>{
  const g=fs.readFileSync(path.join(root,'worker/bliss-gateway.js'),'utf8');
  const m=fs.readFileSync(path.join(root,'worker/metrics.js'),'utf8');
  assert.ok(!/env\.FLAGS\.put\(/.test(m),'metrics ما بيكتبش على KV');
  assert.ok(!/fetch\(/.test(m),'metrics ما بينادي شبكة');
  assert.ok(!/env\.[A-Z_]*(TOKEN|SECRET|KEY)/.test(m),'metrics ما بيقراش أسرار');
  assert.ok(!/\binsert into\b|\bcreate table\b|\bdelete from\b|\bupdate\b/i.test(m),'metrics ما بيلمسش قاعدة بيانات');
  // الصحة العامة (بدون توكن) ما بترجّعش أرقام
  assert.match(g,/const healthData = \{ ok: true \};[\s\S]{0,400}if \(hm\) \{/);
});

/* ── 3) js/data-metrics.js على العميل ── */
function loadClient(){
  const code=fs.readFileSync(path.join(root,'js/data-metrics.js'),'utf8');
  const handlers={};
  class FakeWS{
    constructor(url){this.url=url;this.sent=[];this.h={};}
    send(d){this.sent.push(d);}
    addEventListener(k,f){(this.h[k]=this.h[k]||[]).push(f);}
    _emit(k,ev){(this.h[k]||[]).forEach(f=>f(ev));}
  }
  const calls=[];
  const win={};
  win.fetch=(url)=>{calls.push(String(url));return Promise.resolve({status:200});};
  win.WebSocket=FakeWS;
  win.location={href:'https://app.test/index.html'};
  const doc={readyState:'complete',getElementById:()=>null,createElement:()=>({style:{},addEventListener(){},appendChild(){}}),addEventListener(){}};
  const ctx={window:win,document:doc,URL,location:win.location,Object,Array,String,Math,Date,JSON,console,setTimeout};
  vm.createContext(ctx);vm.runInContext(code,ctx);
  return {win,calls,FakeWS};
}

test('client metrics: طلبات البوابة بتتعد، وغير البوابة والصحة لأ',async()=>{
  const c=loadClient();
  await c.win.fetch('https://bliss-gateway.cairohbis.workers.dev/v1/news/list?world=is_4');
  await c.win.fetch('https://bliss-gateway.cairohbis.workers.dev/v1/health');
  await c.win.fetch('https://api.cloudinary.com/v1_1/x/upload');
  const s=c.win.__blissMetrics.snapshot();
  assert.equal(s.gateway.total,1);
  assert.equal(s.gateway.byRoute['/v1/news/list'],1);
  assert.equal(c.calls.length,3,'الغلاف لازم ينادي الدالة الأصلية دايمًا');
});

test('client metrics: اتصالات واشتراكات ورسائل Realtime منفصلة',()=>{
  const c=loadClient();
  const ws=new c.win.WebSocket('wss://db.test/realtime/v1/websocket');
  ws.send(JSON.stringify({topic:'realtime:news',event:'phx_join',payload:{}}));
  ws.send(JSON.stringify({topic:'phoenix',event:'heartbeat'}));
  ws._emit('message',{});ws._emit('message',{});ws._emit('close',{});
  const s=c.win.__blissMetrics.snapshot();
  assert.equal(s.realtime.connections,1);
  assert.equal(s.realtime.subscriptions,1);
  assert.equal(s.realtime.messages,2);
  assert.equal(s.realtime.closes,1);
  assert.equal(s.realtime.reconnects,0);
});

test('client metrics: الأبعاد الستة موجودة كحقول منفصلة ومفيش مجموع',()=>{
  const c=loadClient();
  const s=c.win.__blissMetrics.snapshot();
  for(const k of ['firestore','gateway','realtime','deviceCache']) assert.ok(k in s,k);
  for(const k of ['getDoc','getDocs','getCount','listeners','snapshots','docsRead','writes']) assert.ok(k in s.firestore,k);
  const flat=JSON.stringify(s).toLowerCase();
  for(const forbidden of ['consumption','saving','combined']) assert.ok(!flat.includes(forbidden),forbidden);
});

/* ── 4) firestore-safe: عدّادات Firestore على الجهاز ── */
test('firestore-safe: عدّادات Firestore موصولة والسلوك الأصلي محفوظ',()=>{
  const s=fs.readFileSync(path.join(root,'js/firestore-safe.js'),'utf8');
  assert.match(s,/_audit\.fs = \{ getDoc: 0, getDocs: 0, getCount: 0, listeners: 0, snapshots: 0, docsRead: 0, writes: 0 \}/);
  assert.match(s,/export function onSnapshot\(\.\.\.args\)/);
  assert.match(s,/return _rawOnSnapshot\.apply\(null, args\);/);
  assert.match(s,/export async function getCountFromServer\(q\)/);
  assert.match(s,/_audit\.fs\.writes\+\+;[\s\S]{0,80}_rawAddDoc/);
  assert.match(s,/import\("\.\/data-metrics\.js"\)\.catch\(\(\) => \{\}\);/);
  // الكاش المحلي للإعدادات ما اتغيّرش
  assert.match(s,/const PREFS_DISK_TTL = 10 \* 60 \* 1000;/);
  assert.match(s,/export async function getAppPrefs\(uid\)/);
});
