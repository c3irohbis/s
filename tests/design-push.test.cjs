/* إشعار نشر التصميم (Push) — النصف اللي ما بيحتاجش سر الـ Worker.
   - applyPushedDesign/handleDesignPush: تطبيق تصميم وصل مع إشعار، بصفر قراءات.
   - المقارنة برقم إصدار متزايد، مش بساعة الجهاز.
   - الاستماع بيتقفل بعد أول snapshot مؤكد، فالنشر ما بيكلّفش قراءة للمتصل.
   - المفتاح مقفول (DESIGN_PUSH_ENABLED=false) لحد ما سر FCM يتضاف للـ Worker.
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
function designEnv(ls,opts){
  const rec={snap:0,unsubs:0,fetch:0,timers:[],next:null};
  const styleEl={style:{setProperty(){},removeProperty(){}},appendChild(){},setAttribute(){},textContent:''};
  const ctx={
    localStorage:ls,
    document:{documentElement:styleEl,head:styleEl,hidden:false,getElementById:()=>null,querySelector:()=>null,
      createElement:()=>styleEl,addEventListener(){}},
    window:{db:{}},
    console:{log(){},warn(){},error(){}},
    setTimeout:(fn,ms)=>{rec.timers.push(ms);return 1;},
    fetch:async()=>{rec.fetch++;return{ok:true};},
    doc:()=>({path:'appSettings/themeColors'}),
    onSnapshot:(ref,next)=>{rec.snap++;rec.next=next;return()=>{rec.unsubs++;};},
    setDoc:async()=>{},
    serverTimestamp:()=>({_methodName:'serverTimestamp'})
  };
  if(opts&&opts.idle) ctx.onSnapshot=()=>{rec.snap++;return()=>{rec.unsubs++;};};
  vm.createContext(ctx);
  vm.runInContext(DESIGN,ctx);
  return {ctx,rec};
}

test('the push key is off and the publish hook sits after a confirmed save',()=>{
  assert.match(SRC,/const DESIGN_PUSH_ENABLED = false;/,'push stays off until the Worker secret exists');
  const i=SRC.indexOf('async function _save()');
  const save=SRC.slice(i,i+1200);
  assert.match(save,/const nextV = Math\.max/,'the publish bumps a version');
  assert.match(save,/_cacheSet\(_current, true\);\s*applyThemeColors\(_current\);\s*_notifyDesignPublish\(nextV\);/,
    'the notification runs only after the write and the local copy update');
  assert.match(SRC,/if \(!DESIGN_PUSH_ENABLED\) return;/,'the notify path exits before any network call while the key is off');
  assert.match(SRC,/\/v1\/design\/publish/,'the Worker route is the publish endpoint');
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
  ls.setItem('_siteDesignCacheAt',String(Date.now()-1000));
  const {ctx,rec}=designEnv(ls,{idle:true});
  const at=Date.now()+1000;
  const applied=ctx.applyPushedDesign({v:7,at,design:{colors:{'bg':'#123456'},light:{}}});
  assert.equal(applied,true,'a newer version is applied');
  assert.ok(ls.getItem('_siteDesignCache'),'the device copy is written from the payload');
  assert.equal(+ls.getItem('_siteDesignCacheAt'),at,'the copy is stamped with the publish time');
  assert.equal(+ls.getItem('_siteDesignCacheV'),7,'the version is stored for the next comparison');
  assert.equal(ctx.__blissReadAudit.designPush,1,'the push counter moves');
  assert.equal(ctx.__blissReadAudit.designServer,0,'no server read happened');
  assert.equal(rec.snap,0,'no listener was created');
  assert.equal(rec.fetch,0,'applying a push never calls the network');
});

test('a message-shaped payload from FCM goes through the same path',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(Date.now()-1000));
  const {ctx}=designEnv(ls,{idle:true});
  assert.equal(ctx.handleDesignPush({type:'design',v:'9',design:{colors:{'bg':'#abcdef'}}}),true,'string numbers are accepted');
  assert.equal(+ls.getItem('_siteDesignCacheV'),9);
  assert.equal(ctx.handleDesignPush({type:'design',payload:JSON.stringify({v:10,design:{colors:{'bg':'#111111'}}})}),true,'a JSON string payload is parsed');
  assert.equal(+ls.getItem('_siteDesignCacheV'),10);
  assert.equal(ctx.handleDesignPush({type:'design',payload:'{not json'}),false,'broken JSON is ignored');
  assert.equal(ctx.handleDesignPush({type:'design'}),false,'a message without a version is ignored');
  assert.equal(+ls.getItem('_siteDesignCacheV'),10,'the last good version survived');
});

test('an older or malformed version never overwrites a newer copy',()=>{
  const ls=makeLS();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{'bg':'#aaaaaa'},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(Date.now()));
  ls.setItem('_siteDesignCacheV','5');
  const {ctx}=designEnv(ls,{idle:true});
  assert.equal(ctx.applyPushedDesign({v:4,design:{colors:{'bg':'#000000'}}}),false,'older version ignored');
  assert.equal(ctx.applyPushedDesign({v:5,design:{colors:{'bg':'#000000'}}}),false,'equal version ignored');
  assert.equal(ctx.applyPushedDesign({design:{colors:{'bg':'#000000'}}}),false,'no version ignored');
  assert.equal(ctx.applyPushedDesign({v:'Infinity',design:{}}),false,'Infinity is not a version');
  assert.equal(ctx.applyPushedDesign({v:-1,design:{}}),false,'negative is not a version');
  assert.equal(ctx.applyPushedDesign(null),false,'junk payload ignored');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors['bg'],'#aaaaaa','the newer copy survived');
  assert.equal(+ls.getItem('_siteDesignCacheV'),5,'the version did not move');
  assert.equal(ctx.__blissReadAudit.designPush,0,'nothing was counted');
});

test('a publish reaches a connected client as one message, with no read and no new listener',()=>{
  const ls=makeLS();
  const at=Date.now();
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{'bg':'#aaaaaa'},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(at));
  ls.setItem('_siteDesignCacheV','3');
  const open=designEnv(ls,{idle:true});
  /* المالك نشر تصميم جديد: الرسالة جايّة بالتصميم كامل مع الإصدار */
  const message={type:'design',v:'4',at:at+1,design:{colors:{'bg':'#222222'},light:{}}};
  assert.equal(open.ctx.handleDesignPush(message),true,'the connected client applies the published design');
  assert.equal(JSON.parse(ls.getItem('_siteDesignCache')).colors['bg'],'#222222','the new colors are live');
  assert.equal(+ls.getItem('_siteDesignCacheV'),4,'the version moved forward');
  assert.equal(open.ctx.__blissReadAudit.designServer,0,'the publish cost the open client zero reads');
  assert.equal(open.ctx.__blissReadAudit.designPush,1,'it was applied from the message');
  assert.equal(open.rec.snap,0,'no listener was opened for the publish');
  assert.equal(open.rec.fetch,0,'applying never calls the network');
});

test('the publish payload carries the design, so the sender needs no Firestore read',()=>{
  const i=SRC.indexOf('async function _notifyDesignPublish');
  const body=SRC.slice(i,i+700);
  assert.match(body,/JSON\.stringify\(\{ v: v, design: _current \}\)/,'the published design travels with the version');
});

test('the listener stops after the first confirmed snapshot so a publish costs no read',()=>{
  const ls=makeLS();
  const {ctx,rec}=designEnv(ls);
  assert.equal(rec.snap,1,'a cold device copy opens one listener');
  rec.next({exists:()=>true,data:()=>({colors:{},light:{},v:3}),metadata:{fromCache:false}});
  assert.equal(rec.unsubs,1,'the listener is closed after the confirmed read');
  assert.equal(vm.runInContext('_listening',ctx),false,'the module knows it is not listening');
  assert.equal(+ls.getItem('_siteDesignCacheV'),3,'the version came with the snapshot');
  const again=designEnv(ls);
  assert.equal(again.rec.snap,0,'the confirmed copy is fresh, so the next open opens no listener');
});

test('a cache-only snapshot keeps the listener open and renews nothing',()=>{
  const ls=makeLS();
  const old=Date.now()-11*60*1000;
  ls.setItem('_siteDesignCache',JSON.stringify({colors:{},light:{}}));
  ls.setItem('_siteDesignCacheAt',String(old));
  const {ctx,rec}=designEnv(ls);
  rec.next({exists:()=>true,data:()=>({colors:{},light:{}}),metadata:{fromCache:true}});
  assert.equal(rec.unsubs,0,'a cached snapshot does not close the listener');
  assert.equal(ls.getItem('_siteDesignCacheAt'),String(old),'a cached snapshot does not renew the window');
  assert.equal(ctx.__blissReadAudit.designServer,0,'a cached snapshot is not a server read');
  rec.next({exists:()=>true,data:()=>({colors:{},light:{},v:2}),metadata:{fromCache:false}});
  assert.equal(rec.unsubs,1,'the confirmed snapshot closes it');
  assert.equal(ctx.__blissReadAudit.designServer,1,'and counts as one read');
});

test('after a push the next open reads nothing, and the window still expires',()=>{
  const ls=makeLS();
  const first=designEnv(ls);
  first.ctx.applyPushedDesign({v:1,design:{colors:{},light:{}}});
  const second=designEnv(ls);
  assert.equal(second.rec.snap,0,'a pushed copy is fresh, so the next open listens to nothing');
  assert.ok(second.rec.timers.some(ms=>ms>0&&ms<=10*60*1000+2000),'the listener is still scheduled for when the pushed copy expires');
});

test('the module exposes no direct Firestore read for the design',()=>{
  assert.ok(!/\bgetDoc\(/.test(SRC),'the design module never reads a document directly');
  assert.match(SRC,/onSnapshot\(_ref\(\)/,'the only read path is the listener, opened only when the copy is stale');
});
