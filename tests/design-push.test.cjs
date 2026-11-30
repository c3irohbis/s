/* مزامنة التصميم زي نظام الرسائل + استقبال إشعار النشر.
   - الاستماع بيفضل متصل طول ما الموقع مفتوح: فتح = قراءة واحدة، نشر والمستخدم
     متصل = قراءة واحدة، تاب مفتوح لساعات = صفر قراءات زيادة، مفيش مؤقت.
   - النسخة المحفوظة بتتطبق فورًا قبل أي قراءة.
   - applyPushedDesign/handleDesignPush بيطبقوا تصميم وصل مع إشعار بصفر قراءات.
   تشغيل: node --test tests/design-push.test.cjs */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const REPO=path.join(__dirname,'..');
const SRC=fs.readFileSync(path.join(REPO,'js/site-design.js'),'utf8');
const NOTIF=fs.readFileSync(path.join(REPO,'js/notif-permission.js'),'utf8');
const DESIGN=SRC.replace(/^import[^\n]*\n/m,'').replaceAll('export ','');

function makeLS(){
  const m=new Map();
  return{getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),clear:()=>m.clear(),_dump:()=>Object.fromEntries(m)};
}
function designEnv(ls){
  const rec={snap:0,unsubs:0,timers:[],next:null,paint:0};
  const styleEl={style:{setProperty(){rec.paint++;},removeProperty(){}},appendChild(){rec.paint++;},setAttribute(){},textContent:''};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,getElementById:()=>null,querySelector:()=>null,
      createElement:()=>styleEl,addEventListener(){}},
    window:{db:{}},console:{log(){},warn(){},error(){}},
    setTimeout:(fn,ms)=>{rec.timers.push(ms);return rec.timers.length;},
    clearTimeout:()=>{},
    fetch:async()=>({ok:true}),
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:(ref,a,b,c)=>{const next=typeof a==='function'?a:b;rec.opts=typeof a==='object'&&a?a:null;rec.err=typeof c==='function'?c:null;rec.snap++;rec.next=next;return()=>{rec.unsubs++;};},
    setDoc:async()=>{},serverTimestamp:()=>({}),
    runTransaction:async(db,fn)=>fn({get:async()=>({exists:()=>false,data:()=>({})}),set:()=>{}})
  };
  vm.createContext(ctx); vm.runInContext(DESIGN,ctx);
  return {ctx,rec};
}

test('the design listener attaches once per open and stays attached',()=>{
  const ls=makeLS();
  const {ctx,rec}=designEnv(ls);
  assert.equal(rec.snap,1,'one listener per open, like the chat tail');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#111111'},light:{},v:3}),metadata:{fromCache:false}});
  assert.equal(rec.unsubs,0,'the listener is never closed after the first snapshot');
  assert.equal(vm.runInContext('_listening',ctx),true,'the module still considers itself listening');
  assert.equal(ctx.__blissReadAudit.designServer,1,'the first snapshot is the one read of the open');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#222222'},light:{},v:4}),metadata:{fromCache:false}});
  assert.equal(ctx.__blissReadAudit.designServer,2,'a publish while connected costs exactly one read');
  assert.equal(rec.snap,1,'and needs no new listener');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#222222','the published design is live');
  assert.equal(+ls.getItem('_siteDesignCacheV'),4,'the version moved with it');
});

test('a tab open for hours schedules no timer and costs no extra reads',()=>{
  const ls=makeLS();
  const {ctx,rec}=designEnv(ls);
  rec.next({exists:()=>true,data:()=>({colors:{},light:{},v:1}),metadata:{fromCache:false}});
  assert.equal(rec.timers.filter(ms=>ms!==500).length,0,'no timer is armed for an expiry or a re-check (500 is the unrelated owner-page watcher)');
  assert.ok(!/CACHE_TTL_MS|DESIGN_RECHECK_MS|visibilitychange|_cacheAge/.test(SRC),'no TTL gating, no periodic check, no visibility re-listen');
  assert.equal(ctx.__blissReadAudit.designServer,1,'the open cost stays at one read however long the tab lives');
});

test('the device copy paints at open before any snapshot arrives',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{bg:'#abcdef'},light:{},v:2}));
  ls.setItem('_siteDesignCacheAt',String(Date.now()));
  const {ctx,rec}=designEnv(ls);
  assert.ok(rec.paint>0,'the saved design is applied immediately');
  assert.equal(ctx.__blissReadAudit.designServer,0,'no server read happened before the snapshot');
  assert.equal(rec.snap,1,'the listener is attached for the confirmation');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#abcdef'},light:{},v:2}),metadata:{fromCache:false}});
  assert.equal(ctx.__blissReadAudit.designServer,1,'the confirming snapshot is the open read');
});

test('a snapshot served from the device cache is not counted as a server read',()=>{
  const ls=makeLS();
  const {ctx,rec}=designEnv(ls);
  rec.next({exists:()=>true,data:()=>({colors:{},light:{}}),metadata:{fromCache:true}});
  assert.equal(ctx.__blissReadAudit.designServer,0,'a cached snapshot is not a server read');
  rec.next({exists:()=>true,data:()=>({colors:{},light:{},v:2}),metadata:{fromCache:false}});
  assert.equal(ctx.__blissReadAudit.designServer,1,'the confirmed snapshot is');
});

test('the push key is off and the publish hook sits after a confirmed save',()=>{
  assert.match(SRC,/const DESIGN_PUSH_ENABLED = false;/,'push stays off until the Worker secret exists');
  const i=SRC.indexOf('async function _save()');
  const save=SRC.slice(i,i+2200);
  assert.match(save,/nextV = Math\.max\(docV, _appliedV, _cacheVersion\(\)\) \+ 1/,'the publish bumps a version from the committed one');
  assert.match(save,/await runTransaction\(window\.db/,'the version bump and the write are one atomic step');
  assert.match(save,/_cacheSet\(_current, true\);\s*applyThemeColors\(_current\);\s*\}\s*_notifyDesignPublish\(nextV\);/,
    'the notification runs only after the write and the local copy update');
  assert.match(save,/if \(nextV >= _appliedV\)/,'a newer design that landed during the save is never rolled back');
  assert.match(SRC,/if \(!DESIGN_PUSH_ENABLED\) return;/,'the notify path exits before any network call while the key is off');
  assert.match(SRC,/\/v1\/design\/publish/,'the Worker route is the publish endpoint');
  assert.match(SRC,/JSON\.stringify\(\{ v: v, design: _current \}\)/,'the published design travels with the version');
});

test('the FCM message handler is wired to the design receive point',()=>{
  assert.match(SRC,/window\.__blissDesignPush = handleDesignPush;/,'the receive point is exposed for the message handler');
  const i=NOTIF.indexOf('data.type === "design"');
  assert.ok(i>0,'notif-permission handles design messages');
  const around=NOTIF.slice(i,i+260);
  assert.match(around,/window\.__blissDesignPush/,'the design branch calls the receive point');
  assert.match(around,/return;/,'a design message never falls through to a visible notification');
  assert.ok(i<NOTIF.indexOf('showForegroundNotif(data.title'),'the design branch runs before the visible notification');
});

test('a pushed design applies from the payload with zero Firestore reads',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheV','6');
  const {ctx,rec}=designEnv(ls);
  const at=Date.now()+1000;
  const applied=ctx.applyPushedDesign({v:7,at,design:{colors:{bg:'#123456'},light:{}}});
  assert.equal(applied,true,'a newer version is applied');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#123456','the pushed colors are live');
  assert.equal(+ls.getItem('_siteDesignCacheAt'),at,'the copy is stamped with the publish time');
  assert.equal(+ls.getItem('_siteDesignCacheV'),7,'the version is stored for the next comparison');
  assert.equal(ctx.__blissReadAudit.designPush,1,'the push counter moves');
  assert.equal(ctx.__blissReadAudit.designServer,0,'no server read happened');
  assert.equal(rec.snap,1,'the open listener is untouched');
});

test('a message-shaped payload from FCM goes through the same path',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheV','8');
  const {ctx}=designEnv(ls);
  assert.equal(ctx.handleDesignPush({type:'design',v:'9',design:{colors:{bg:'#abcdef'}}}),true,'string numbers are accepted');
  assert.equal(+ls.getItem('_siteDesignCacheV'),9);
  assert.equal(ctx.handleDesignPush({type:'design',payload:JSON.stringify({v:10,design:{colors:{bg:'#111111'}}})}),true,'a JSON string payload is parsed');
  assert.equal(+ls.getItem('_siteDesignCacheV'),10);
  assert.equal(ctx.handleDesignPush({type:'design',payload:'{not json'}),false,'broken JSON is ignored');
  assert.equal(ctx.handleDesignPush({type:'design'}),false,'a message without a version is ignored');
  assert.equal(+ls.getItem('_siteDesignCacheV'),10,'the last good version survived');
});

test('an older or malformed version never overwrites a newer copy',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{bg:'#aaaaaa'},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(Date.now()));
  ls.setItem('_siteDesignCacheV','5');
  const {ctx}=designEnv(ls);
  assert.equal(ctx.applyPushedDesign({v:4,design:{colors:{bg:'#000000'}}}),false,'older version ignored');
  assert.equal(ctx.applyPushedDesign({v:5,design:{colors:{bg:'#000000'}}}),false,'equal version ignored');
  assert.equal(ctx.applyPushedDesign({design:{colors:{bg:'#000000'}}}),false,'no version ignored');
  assert.equal(ctx.applyPushedDesign({v:'Infinity',design:{}}),false,'Infinity is not a version');
  assert.equal(ctx.applyPushedDesign({v:-1,design:{}}),false,'negative is not a version');
  assert.equal(ctx.applyPushedDesign(null),false,'junk payload ignored');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#aaaaaa','the newer copy survived');
  assert.equal(+ls.getItem('_siteDesignCacheV'),5,'the version did not move');
  assert.equal(ctx.__blissReadAudit.designPush,0,'nothing was counted');
});

test('a listener that fails to attach retries instead of going quiet',()=>{
  const ls=makeLS();
  const rec={timers:[],snap:0};
  const styleEl={style:{setProperty(){},removeProperty(){}},appendChild(){},setAttribute(){},textContent:''};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,getElementById:()=>null,querySelector:()=>null,
      createElement:()=>styleEl,addEventListener(){}},
    window:{db:{}},console:{log(){},warn(){},error(){}},
    setTimeout:(fn,ms)=>{rec.timers.push(ms);return rec.timers.length;},
    clearTimeout:()=>{},
    fetch:async()=>({ok:true}),
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:()=>{rec.snap++;throw Error('sync-fail');},
    setDoc:async()=>{},serverTimestamp:()=>({})
  };
  vm.createContext(ctx); vm.runInContext(DESIGN,ctx);
  assert.equal(rec.snap,1,'attach was attempted');
  assert.equal(vm.runInContext('_listening',ctx),false,'the flag is reset after a synchronous failure');
  assert.ok(rec.timers.some(ms=>ms>=3000),'a retry is scheduled with a backoff delay');
});

test('listener retries never give up while the tab is open, and the delay stays capped',()=>{
  const ls=makeLS();
  const {rec}=designEnv(ls);
  assert.equal(typeof rec.err,'function','the listener has an error callback');
  for(let i=0;i<200;i++) rec.err();
  const delays=rec.timers.filter(ms=>ms!==500);
  assert.ok(delays.length>=200,'every failure schedules another attempt, with no final stop');
  assert.ok(Math.max(...delays)<=60000,'the backoff is capped at one minute');
  assert.ok(delays[0]>=3000,'and it starts with a real delay, not a tight loop');
});

test('the module exposes no direct Firestore read for the design',()=>{
  assert.ok(!/\bgetDoc\(/.test(SRC),'the design module never reads a document directly');
  assert.match(SRC,/onSnapshot\(_ref\(\)/,'the only read path is the persistent listener');
});

test('the listener asks for metadata changes, so the server confirmation actually arrives',()=>{
  const ls=makeLS();
  const {rec}=designEnv(ls);
  assert.equal(rec.opts&&rec.opts.includeMetadataChanges,true,'without it a cache->server flip on the same data never fires');
});

test('an older snapshot cannot drag the design back after a newer one was applied',()=>{
  const ls=makeLS();
  const {ctx,rec}=designEnv(ls);
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#101010'},light:{},v:4}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#101010');
  assert.equal(ctx.applyPushedDesign({v:5,design:{colors:{bg:'#505050'},light:{}}}),true,'a newer push applies');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#505050');
  assert.equal(+ls.getItem('_siteDesignCacheV'),5);
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#404040'},light:{},v:4}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#505050','the old version stays cancelled');
  assert.equal(+ls.getItem('_siteDesignCacheV'),5,'the version never goes backwards');
  assert.equal(vm.runInContext('_appliedV',ctx),5);
});

test('a device copy can never be overwritten by an older version',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{bg:'#909090'},light:{},v:9}));
  ls.setItem('_siteDesignCacheV','9');
  const {rec}=designEnv(ls);
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#909090','the newer copy is what paints at open');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#080808'},light:{},v:8}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#909090','a stale snapshot does not replace it');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#0a0a0a'},light:{},v:10}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#0a0a0a','a real new publish does');
  assert.equal(+ls.getItem('_siteDesignCacheV'),10);
});

test('an unversioned copy only applies while nothing versioned has been applied',()=>{
  const ls=makeLS();
  const {rec}=designEnv(ls);
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#111111'},light:{}}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#111111','first paint accepts a doc with no version');
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#222222'},light:{},v:2}),metadata:{fromCache:false}});
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#333333'},light:{}}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#222222','after a versioned apply, an unversioned one is stale');
});

/* ── نشر المالك: الإصدار اللي اتحفظ فعلًا لازم يوصل للنسخة المحلية ── */
function ownerEnv(ls){
  const rec={writes:[],snap:0,next:null};
  const styleEl={style:{setProperty(){},removeProperty(){}},appendChild(){},setAttribute(){},textContent:''};
  const btn={disabled:false,onclick:null,classList:{toggle(){}}};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,
      getElementById:(id)=>id==='sdSave'?btn:null,querySelector:()=>null,createElement:()=>styleEl,addEventListener(){}},
    window:{db:{},isOwner:()=>true,currentUser:{uid:'owner-1'}},
    console:{log(){},warn(){},error(){}},
    setTimeout:()=>1,clearTimeout:()=>{},
    fetch:async()=>({ok:true}),
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:(ref,a,b)=>{rec.snap++;rec.next=typeof a==='function'?a:b;return()=>{};},
    setDoc:async(ref,data)=>{rec.writes.push(data);return undefined;},
    runTransaction:async(db,fn)=>{const tx={get:async()=>({exists:()=>false,data:()=>({})}),set:(ref,data)=>{rec.writes.push(data);}};return fn(tx);},
    serverTimestamp:()=>({})
  };
  vm.createContext(ctx); vm.runInContext(DESIGN,ctx);
  return {ctx,rec};
}
function draftOf(hex){
  const colors={};['bg','bg2','card','card2','border','hover','hover-border','deep'].forEach(k=>colors[k]=hex);
  const light={};['bg','bg2','card','card2','border','hover','hover-border','deep','text'].forEach(k=>light[k]=hex);
  return {colors,glassA:0.7,glassALight:0.7,light};
}

test('a publish stamps the saved version on the local copy, so the next publish increments',async()=>{
  const ls=makeLS();
  const {ctx,rec}=ownerEnv(ls);
  vm.runInContext('_draft = '+JSON.stringify(draftOf('#123456')),ctx);
  await vm.runInContext('_save()',ctx);
  assert.equal(rec.writes.length,1,'one write');
  assert.equal(rec.writes[0].v,1,'the first publish is version 1');
  assert.equal(+ls.getItem('_siteDesignCacheV'),1,'the device copy carries the version that was saved');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).v,1,'and so does the stored copy');
  assert.equal(vm.runInContext('_appliedV',ctx),1);
  /* نشر تاني: لازم يبقى 2 مش 1 تاني */
  vm.runInContext('_draft = '+JSON.stringify(draftOf('#654321')),ctx);
  await vm.runInContext('_save()',ctx);
  assert.equal(rec.writes[1].v,2,'the second publish increments instead of repeating');
  assert.equal(+ls.getItem('_siteDesignCacheV'),2);
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#654321','the new design is the one live');
  /* snapshot متأخر بالإصدار 1 ما يرجّعش التصميم القديم */
  rec.next({exists:()=>true,data:()=>({colors:{bg:'#123456'},light:{},v:1}),metadata:{fromCache:false}});
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors.bg,'#654321','the cancelled version cannot come back');
});

test('a push that lands while the owner is still saving never rolls the applied version back',async()=>{
  const ls=makeLS();
  const {ctx,rec}=ownerEnv(ls);
  let release;
  const gate=new Promise(r=>{release=r;});
  ctx.runTransaction=async(db,fn)=>{const tx={get:async()=>({exists:()=>false,data:()=>({})}),set:(ref,data)=>{rec.writes.push(data);}};await fn(tx);await gate;};
  vm.runInContext('_draft = '+JSON.stringify(draftOf('#123456')),ctx);
  const saving=vm.runInContext('_save()',ctx);
  /* إشعار بإصدار 6 بيوصل قبل ما الكتابة تخلص */
  assert.equal(ctx.applyPushedDesign({v:6,design:{colors:{bg:'#666666'},light:{}}}),true);
  assert.equal(vm.runInContext('_appliedV',ctx),6);
  release();
  await saving;
  const applied=vm.runInContext('_appliedV',ctx);
  const cachedV=+ls.getItem('_siteDesignCacheV');
  assert.ok(applied>=6,'the applied version never steps back to the saved one (got '+applied+')');
  assert.ok(cachedV>=6,'and the device copy never goes back either (got '+cachedV+')');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).v,cachedV,'the stored copy carries the applied version');
  assert.equal(rec.writes.length,1,'one document write');
  assert.ok(rec.writes[0].v>=6,'the committed version is not below the one already live');
});
