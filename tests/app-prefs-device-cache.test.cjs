/* إعدادات المظهر: قراءة واحدة مشتركة + كاش جهاز (صفر قراءات في الفتح العادي).
   - getAppPrefs: كاش localStorage أولاً، وبعده قراءة واحدة من السيرفر (dedup).
   - أي كتابة من المستخدم نفسه بتحدّث الكاش فورًا.
   - site-design: الاستماع للتصميم بيتفتح فقط لما كاش الجهاز ينتهي.
   تشغيل: node --test tests/app-prefs-device-cache.test.cjs
   مع SDK حقيقي: FIREBASE_SDK_DIR=/tmp/fbsdk REQUIRE_REAL_SDK=1 node --test tests/app-prefs-device-cache.test.cjs */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const REPO=path.join(__dirname,'..');
const SAFE=fs.readFileSync(path.join(REPO,'js/firestore-safe.js'),'utf8')
  .replace(/export \* from "[^"]+";/,'')
  .replace(/import \{[\s\S]*?\} from "[^"]+";/,'')
  .replaceAll('export ','');
const DESIGN=fs.readFileSync(path.join(REPO,'js/site-design.js'),'utf8');
const CONSUMERS=['js/bubble-color.js','js/bubble-blur.js','js/other-bubble-color.js','js/settings-modal.js'];

function makeLS(){const m=new Map();return{getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),clear:()=>m.clear(),_dump:()=>Object.fromEntries(m)};}
function snapOf(data,fromCache){return{exists:()=>true,data:()=>data,metadata:{fromCache:!!fromCache}};}

/* كل "فتح للموقع" = سياق vm جديد (الذاكرة بتتصفّر) بنفس localStorage */
function openSite(ls,calls,opts={}){
  const ctx={
    currentUser:opts.uid===null?null:{uid:opts.uid||'me'},
    db:{},
    localStorage:ls,
    _rawGetDoc:r=>new Promise((resolve,reject)=>{calls.push({path:r.path,resolve,reject});}),
    _rawGetDocs:async()=>({docs:[]}),
    getDocFromCache:async()=>{throw Error('offline');},
    getDocsFromCache:async()=>{throw Error('offline');},
    _rawSetDoc:async()=>{},
    _rawUpdateDoc:async()=>{},
    _rawAddDoc:async()=>({id:'x'}),
    _rawDeleteDoc:async()=>{},
    _rawWriteBatch:()=>({}),
    _rawRunTransaction:async()=>{},
    _doc:(db,...parts)=>({path:parts.join('/'),firestore:db})
  };
  vm.createContext(ctx);
  vm.runInContext(SAFE,ctx);
  return ctx;
}

test('first open reads once from the server and saves the device copy',async()=>{
  const ls=makeLS(),calls=[];
  const ctx=openSite(ls,calls);
  const p=ctx.getAppPrefs('me');
  assert.equal(calls.length,1,'one server read');
  calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#123456'}));
  const d=await p;
  assert.deepEqual(d,{theme:'dark',bubbleColor:'#123456'});
  assert.ok(ls.getItem('_appPrefsCache'),'device copy written');
  assert.equal(ctx.__blissReadAudit.prefsServer,1);
});

test('a normal open inside the window costs zero reads (fresh page, same device)',async()=>{
  const ls=makeLS(),calls=[];
  const first=openSite(ls,calls);
  const p=first.getAppPrefs('me');calls[0].resolve(snapOf({theme:'light'}));await p;
  const second=openSite(ls,calls);                 // إعادة تحميل الصفحة: ذاكرة جديدة
  const d=await second.getAppPrefs('me');
  assert.equal(calls.length,1,'no extra read on the second open');
  assert.equal(d.theme,'light');
  assert.equal(second.__blissReadAudit.prefsDisk,1);
  assert.equal(second.__blissReadAudit.prefsServer,0);
});

test('after the window expires one shared read happens again',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'light'}));await p;
  const o=JSON.parse(ls.getItem('_appPrefsCache'));o.at=Date.now()-11*60*1000;ls.setItem('_appPrefsCache',JSON.stringify(o));
  const b=openSite(ls,calls);
  const p2=b.getAppPrefs('me');
  assert.equal(calls.length,2,'expired copy triggers exactly one read');
  calls[1].resolve(snapOf({theme:'dark'}));await p2;
});

test('the four appearance screens share one read and never call getDoc directly',async()=>{
  const ls=makeLS(),calls=[];
  const ctx=openSite(ls,calls);
  const pending=[ctx.getAppPrefs('me'),ctx.getAppPrefs('me'),ctx.getAppPrefs('me'),ctx.getAppPrefs('me')];
  assert.equal(calls.length,1,'four callers, one attempt');
  calls[0].resolve(snapOf({theme:'dark'}));await Promise.all(pending);
  assert.equal(calls.length,1);
});

test('the user own write updates the device copy, so the next open still costs zero',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111'}));await p;
  await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{bubbleColor:'#abcdef'},{merge:true});
  const b=openSite(ls,calls);
  const d=await b.getAppPrefs('me');
  assert.equal(calls.length,1,'write did not force a re-read');
  assert.equal(d.bubbleColor,'#abcdef','merged value is served');
  assert.equal(d.theme,'dark','other fields survive the merge');
  assert.equal(a.__blissReadAudit.prefsWrites,1);
});

test('another account on the same device is never served the cached copy',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark'}));await p;
  const b=openSite(ls,calls,{uid:'other'});
  const p2=b.getAppPrefs('other');
  assert.equal(calls.length,2,'different uid must read');
  calls[1].resolve(snapOf({theme:'light'}));await p2;
});

test('offline (from-cache) snapshots and missing docs are never stored as fresh',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark'},true));await p;
  assert.equal(ls.getItem('_appPrefsCache'),null,'offline copy is not persisted');
  const b=openSite(ls,calls);
  const p2=b.getAppPrefs('me');assert.equal(calls.length,2);calls[1].resolve({exists:()=>false,data:()=>undefined,metadata:{fromCache:false}});
  assert.equal(await p2,null);
  assert.equal(ls.getItem('_appPrefsCache'),null,'missing doc is not persisted');
});

test('a failed read is not cached and the next open retries',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].reject(Error('server'));await assert.rejects(p);
  assert.equal(ls.getItem('_appPrefsCache'),null);
  const b=openSite(ls,calls);
  const p2=b.getAppPrefs('me');assert.equal(calls.length,2);calls[1].resolve(snapOf({theme:'dark'}));await p2;
});

test('appearance screens read prefs through getAppPrefs, not a private getDoc',()=>{
  for(const f of CONSUMERS){
    const src=fs.readFileSync(path.join(REPO,f),'utf8');
    assert.ok(/getAppPrefs/.test(src),f+' must use the shared loader');
    assert.ok(!/getDoc\(doc\(window\.db,\s*"users",\s*uid,\s*"settings",\s*"appPrefs"\)\)/.test(src),f+' must not read appPrefs directly');
  }
});

test('site design is applied from the device copy and only listens when it is stale',()=>{
  assert.ok(/const CACHE_AT_KEY/.test(DESIGN),'design cache timestamp key');
  assert.ok(/const CACHE_TTL_MS/.test(DESIGN),'design cache window');
  assert.ok(/_cacheAge\(\)/.test(DESIGN),'cache age is checked');
  assert.ok(/if \(age >= CACHE_TTL_MS\) \{ _listen\(\); return; \}/.test(DESIGN),'listener opens only when stale');
  assert.ok(!/\n_listen\(\);\n/.test(DESIGN),'no unconditional listener at load');
  assert.ok(/visibilitychange/.test(DESIGN),'re-check when the app returns to the foreground');
  assert.ok(/localStorage\.setItem\(CACHE_AT_KEY/.test(DESIGN),'the window is stamped from the device copy');
  assert.ok(/_cacheSet\(_current, confirmed\)/.test(DESIGN),'only a server snapshot stamps the window');
  assert.ok(/snap\.metadata\?\.fromCache === false/.test(DESIGN),'confirmation is explicit, never assumed when metadata is missing');
});

/* ── SDK حقيقي: المسار اللي بيتقرأ فعلًا لازم يطابق مفتاح الكاش ── */
const DIRS=[process.env.FIREBASE_SDK_DIR&&process.env.FIREBASE_SDK_DIR+'/node_modules','/tmp/fbsdk/node_modules','/tmp/fbtest/node_modules','.'].filter(Boolean);
let fb=null;for(const d of DIRS){try{fb=require(require.resolve('firebase/firestore',{paths:[d]}));break}catch(e){}}
const need=process.env.REQUIRE_REAL_SDK==='1';
test('real SDK: the prefs ref path matches the cache key and dedups to one attempt',{skip:!fb&&!need},async()=>{
  assert.ok(fb,'firebase SDK required');
  const {initializeApp}=require(require.resolve('firebase/app',{paths:DIRS}));
  const db=fb.getFirestore(initializeApp({projectId:'demo-prefs',apiKey:'x'},'p'+Date.now()));
  const ref=fb.doc(db,'users','me','settings','appPrefs');
  assert.equal(ref.path,'users/me/settings/appPrefs');
  const calls=[];
  const ctx=openSite(makeLS(),calls);
  ctx._doc=fb.doc;
  ctx._rawGetDoc=r=>{calls.push(r.path);return Promise.reject(Error('server'));};
  ctx.getDocFromCache=async()=>{throw Error('offline');};
  const a=ctx.getDoc(ref),b=ctx.getDoc(ref);
  await assert.rejects(a);await assert.rejects(b);
  assert.equal(calls.length,1,'real refs from the SDK share one attempt');
  assert.equal(calls[0],'users/me/settings/appPrefs');
});

/* ── P0: الكتابة الجزئية ما تحذفش باقي الإعدادات، والفشل ما يغيّرش النسخة المؤكدة ── */
test('updateDoc merges into the device copy instead of replacing it',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111',bubbleBlur:40,otherBubbleColor:'#222222'}));await p;
  await a.updateDoc({path:'users/me/settings/appPrefs',firestore:a.db},{bubbleColor:'#abcdef'});
  const b=openSite(ls,calls);
  const d=await b.getAppPrefs('me');
  assert.equal(calls.length,1,'no re-read after a partial update');
  assert.equal(d.bubbleColor,'#abcdef');
  assert.equal(d.bubbleBlur,40,'other fields survive an updateDoc');
  assert.equal(d.otherBubbleColor,'#222222');
  assert.equal(d.theme,'dark');
});

test('a failed write leaves the confirmed device copy untouched',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111'}));await p;
  const before=ls.getItem('_appPrefsCache');
  a._rawSetDoc=async()=>{throw Error('permission-denied');};
  await assert.rejects(a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{bubbleColor:'#abcdef'},{merge:true}));
  assert.equal(ls.getItem('_appPrefsCache'),before,'nothing is written before the server confirms');
  const b=openSite(ls,calls);
  const d=await b.getAppPrefs('me');
  assert.equal(d.bubbleColor,'#111111','the old confirmed value is still served');
  assert.equal(calls.length,1);
});

/* ── P1: دلالات Firestore الخاصة — بدل ما نخزّن نسخة مش مؤكدة، بنبطل الكاش ── */
test('nested maps, dotted paths and field sentinels drop the device copy instead of faking a merge',async()=>{
  const cases=[
    {label:'nested map',data:{chatPrefs:{enterSend:true}}},
    {label:'dotted path',data:{'chatPrefs.enterSend':true}},
    {label:'serverTimestamp sentinel',data:{themeAt:{_methodName:'serverTimestamp'}}},
    {label:'deleteField sentinel',data:{bubbleBlur:{_methodName:'deleteField'}}}
  ];
  for(const c of cases){
    const ls=makeLS(),calls=[];
    const a=openSite(ls,calls);
    const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',bubbleBlur:40}));await p;
    await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},c.data,{merge:true});
    assert.equal(ls.getItem('_appPrefsCache'),null,c.label+': device copy dropped, not patched');
    const b=openSite(ls,calls);
    const p2=b.getAppPrefs('me');
    assert.equal(calls.length,2,c.label+': next open reads once');
    calls[1].resolve(snapOf({theme:'dark',bubbleBlur:40}));await p2;
  }
});

/* ── تبديل الحسابات والخروج والعودة ── */
test('account A -> sign out -> account B -> back to A never mixes prefs',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('A');calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111'}));await p;
  await a.setDoc({path:'users/A/settings/appPrefs',firestore:a.db},{bubbleColor:'#222222'},{merge:true});
  const signedOut=openSite(ls,calls,{uid:null});
  assert.equal(await signedOut.getAppPrefs(),null,'signed out: no uid, no read');
  assert.equal(calls.length,1);
  const b=openSite(ls,calls,{uid:'B'});
  const p2=b.getAppPrefs('B');assert.equal(calls.length,2,'B reads its own doc');calls[1].resolve(snapOf({theme:'light'}));await p2;
  const back=openSite(ls,calls,{uid:'A'});
  const p3=back.getAppPrefs('A');assert.equal(calls.length,3,'A reads again rather than trusting B copy');calls[2].resolve(snapOf({theme:'dark',bubbleColor:'#222222'}));
  const d=await p3;
  assert.equal(d.bubbleColor,'#222222');
});

/* ── الترحيلات: الكتابة بتحدّث الكاش وبتثبت علم الترحيل، فالترحيل ما يتكررش ── */
test('migration writes keep the device copy consistent and mark the V2 flags',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',otherBubbleColor:'#ffffff',chatFontWeight:3}));await p;
  await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{otherBubbleColor:null,otherBubbleColorV2:true},{merge:true});
  await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{chatFontWeight:6,chatFontWeightV2:true},{merge:true});
  const b=openSite(ls,calls);
  const d=await b.getAppPrefs('me');
  assert.equal(calls.length,1,'migrations cost no extra read');
  assert.equal(d.otherBubbleColorV2,true,'V2 flag is persisted');
  assert.equal(d.otherBubbleColor,null);
  assert.equal(d.chatFontWeight,6);
  assert.equal(d.chatFontWeightV2,true,'chatFontWeight migration is not repeated');
  assert.equal(d.theme,'dark','unrelated prefs survive both migrations');
});

test('a newer local theme choice replaces an older cached one instead of being overwritten',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',themeAt:1000}));await p;
  assert.equal((await (async()=>{const b=openSite(ls,calls);return b.getAppPrefs('me');})()).themeAt,1000,'server timestamp is preserved for the local-vs-server comparison');
  await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{theme:'light',themeAt:5000},{merge:true});
  const c=openSite(ls,calls);
  const d=await c.getAppPrefs('me');
  assert.equal(calls.length,1);
  assert.equal(d.theme,'light','the newer local choice survives the next open');
  assert.equal(d.themeAt,5000);
});

/* ── site-design: دورة حياة الاستماع ── */
function designEnv(ls,opts){
  const rec={snap:0,timers:[]};
  const styleEl={style:{setProperty(){},removeProperty(){}},appendChild(){},setAttribute(){},textContent:''};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,getElementById:()=>null,querySelector:()=>null,
      createElement:()=>styleEl,addEventListener(){}},
    window:{db:{}},
    console:{log(){},warn(){},error(){}},
    setTimeout:(fn,ms)=>{rec.timers.push(ms);return 1;},
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:()=>{rec.snap++;if(opts&&opts.throwSync)throw Error('sync-fail');return()=>{};},
    setDoc:async()=>{},
    serverTimestamp:()=>({_methodName:'serverTimestamp'})
  };
  vm.createContext(ctx);
  vm.runInContext(DESIGN.replace(/^import[^\n]*\n/m,'').replaceAll('export ',''),ctx);
  return {ctx,rec};
}
test('site design: a stale device copy opens the listener, a fresh one does not',()=>{
  const stale=designEnv(makeLS(),{});
  assert.equal(stale.rec.snap,1,'no cache -> listen once');
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(Date.now()));
  const fresh=designEnv(ls,{});
  assert.equal(fresh.rec.snap,0,'fresh device copy -> zero reads');
  assert.ok(fresh.rec.timers.some(ms=>ms>0&&ms<=10*60*1000+2000),'listener is scheduled for when the copy expires');
});
test('site design: a listener that throws while being created does not stay stuck',()=>{
  const ls=makeLS();
  const env=designEnv(ls,{throwSync:true});
  assert.equal(env.rec.snap,1,'creation was attempted');
  assert.equal(vm.runInContext('_listening',env.ctx),false,'flag reset after a synchronous failure');
  assert.ok(env.rec.timers.includes(15000),'retry is scheduled');
});

test('site design: a snapshot served from the device cache never renews the window',()=>{
  const ls=makeLS();
  const old=Date.now()-11*60*1000;
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(old));
  let cb=null;
  const styleEl={style:{setProperty(){},removeProperty(){}},appendChild(){},setAttribute(){},textContent:''};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,getElementById:()=>null,querySelector:()=>null,
      createElement:()=>styleEl,addEventListener(){}},
    window:{db:{}},console:{log(){},warn(){},error(){}},setTimeout:()=>1,
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:(ref,next)=>{cb=next;return()=>{};},
    setDoc:async()=>{},serverTimestamp:()=>({})
  };
  vm.createContext(ctx);
  vm.runInContext(DESIGN.replace(/^import[^\n]*\n/m,'').replaceAll('export ',''),ctx);
  assert.ok(cb,'a stale device copy opens the listener');
  cb({exists:()=>true,data:()=>({colors:{},light:{}}),metadata:{fromCache:true}});
  assert.equal(ls.getItem('_siteDesignCacheAt'),String(old),'a cached snapshot does not renew the window');
  assert.equal(ctx.__blissReadAudit.designServer,0,'a cached snapshot is not counted as a server read');
  cb({exists:()=>true,data:()=>({colors:{},light:{}}),metadata:{fromCache:false}});
  assert.notEqual(ls.getItem('_siteDesignCacheAt'),String(old),'a server snapshot renews the window');
  assert.equal(ctx.__blissReadAudit.designServer,1,'a server snapshot counts as one read');
});

test('setDoc with mergeFields drops the device copy instead of faking a partial merge',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111',bubbleBlur:40}));await p;
  await a.setDoc({path:'users/me/settings/appPrefs',firestore:a.db},{bubbleColor:'#abcdef'},{mergeFields:['bubbleColor']});
  assert.equal(ls.getItem('_appPrefsCache'),null,'mergeFields is a partial merge we do not simulate');
  const b=openSite(ls,calls);
  const p2=b.getAppPrefs('me');assert.equal(calls.length,2);calls[1].resolve(snapOf({theme:'dark',bubbleColor:'#abcdef',bubbleBlur:40}));await p2;
});

/* كل أغلفة الكتابة: النسخة المحلية ما بتتغيّرش غير بعد ما السيرفر يأكّد. */
function prefsReady(){
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  const p=a.getAppPrefs('me');
  calls[0].resolve(snapOf({theme:'dark',bubbleColor:'#111111'}));
  return p.then(()=>({ls,calls,a,before:ls.getItem('_appPrefsCache')}));
}

test('writeBatch commits the device copy only after the server confirms',async()=>{
  const {ls,a,before}=await prefsReady();
  let release;const wait=new Promise(r=>{release=r;});
  let commits=0;
  a._rawWriteBatch=()=>({set(){},update(){},delete(){},commit(){commits++;return wait;}});
  const batch=a.writeBatch(a.db);
  batch.set({path:'users/me/settings/appPrefs'},{theme:'light'});
  const done=batch.commit();
  await new Promise(r=>setImmediate(r));
  assert.equal(commits,1,'the real batch commit was called once');
  assert.equal(ls.getItem('_appPrefsCache'),before,'device copy untouched before the server confirms');
  release();
  await done;
  assert.equal(JSON.parse(ls.getItem('_appPrefsCache')).data.theme,'light','patched after commit resolves');
});

test('a failed writeBatch leaves the confirmed device copy untouched',async()=>{
  const {ls,a,before}=await prefsReady();
  a._rawWriteBatch=()=>({set(){},update(){},delete(){},commit:async()=>{throw Error('permission-denied');}});
  const batch=a.writeBatch(a.db);
  batch.update({path:'users/me/settings/appPrefs'},{theme:'light'});
  await assert.rejects(batch.commit(),/permission-denied/);
  assert.equal(ls.getItem('_appPrefsCache'),before,'a rejected batch never touches the device copy');
});

test('runTransaction applies the device copy only after the transaction resolves',async()=>{
  const {ls,a,before}=await prefsReady();
  let release;const wait=new Promise(r=>{release=r;});
  a._rawRunTransaction=async(db,fn)=>{
    const tx={get:async()=>({exists:()=>false}),set(){},update(){},delete(){}};
    await fn(tx);await wait;return 'ok';
  };
  const done=a.runTransaction(a.db,(tx)=>{tx.update({path:'users/me/settings/appPrefs'},{theme:'blue'});return 'x';});
  await new Promise(r=>setImmediate(r));
  assert.equal(ls.getItem('_appPrefsCache'),before,'device copy untouched while the transaction is open');
  release();
  assert.equal(await done,'ok');
  assert.equal(JSON.parse(ls.getItem('_appPrefsCache')).data.theme,'blue','patched after the transaction commits');
});

test('a failed runTransaction never touches the device copy',async()=>{
  const {ls,a,before}=await prefsReady();
  a._rawRunTransaction=async(db,fn)=>{
    const tx={get:async()=>({exists:()=>false}),set(){},update(){},delete(){}};
    await fn(tx);throw Error('aborted');
  };
  await assert.rejects(a.runTransaction(a.db,(tx)=>{tx.set({path:'users/me/settings/appPrefs'},{theme:'blue'});}),/aborted/);
  assert.equal(ls.getItem('_appPrefsCache'),before,'an aborted transaction never touches the device copy');
});

test('a failed deleteDoc leaves the confirmed device copy untouched',async()=>{
  const {ls,a,before}=await prefsReady();
  a._rawDeleteDoc=async()=>{throw Error('permission-denied');};
  await assert.rejects(a.deleteDoc({path:'users/me/settings/appPrefs',firestore:a.db}),/permission-denied/);
  assert.equal(ls.getItem('_appPrefsCache'),before,'a rejected delete never clears the device copy');
});

test('deleting the prefs document drops only this account device copy',async()=>{
  const {ls,a}=await prefsReady();
  await a.deleteDoc({path:'users/someone-else/settings/appPrefs',firestore:a.db});
  assert.ok(ls.getItem('_appPrefsCache'),'another account does not clear this device copy');
  await a.deleteDoc({path:'users/me/settings/appPrefs',firestore:a.db});
  assert.equal(ls.getItem('_appPrefsCache'),null,'the deleted document is not served from the device copy');
});

test('an offline read never becomes a fresh device copy, and the offline fallback still serves data',async()=>{
  const ls=makeLS(),calls=[];
  const a=openSite(ls,calls);
  a._rawGetDoc=async()=>{throw Error('offline');};
  a.getDocFromCache=async()=>({exists:()=>true,data:()=>({theme:'dark',bubbleBlur:70}),metadata:{fromCache:true}});
  const d=await a.getAppPrefs('me');
  assert.equal(d.bubbleBlur,70,'offline fallback still returns the cached document');
  assert.equal(ls.getItem('_appPrefsCache'),null,'offline data is not stamped as a fresh server copy');
});
