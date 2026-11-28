const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('path');
const {makeFakeIDB}=require('./_fake-idb.cjs');
const code=fs.readFileSync(path.join(__dirname,'../js/chat-listener.js'),'utf8')
  .replace(/import[\s\S]*?from "[^"]+";/g,'');
const cachePath=path.join(__dirname,'../js/chat-cache.js');
const flush=()=>new Promise(r=>setTimeout(r,0));

async function fixture(opts={}){
  const listeners=[],reads=[],events={},rows=new Map();
  let active=true, worldVal='w';
  const idb=makeFakeIDB(opts.idb||{});
  const cacheMod=await import(cachePath);
  const node=()=>({style:{},classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),querySelector:()=>null,appendChild(){},
    remove(){rows.delete(this.id)},isConnected:true});
  const container={...node(),scrollHeight:0,scrollTop:0,clientHeight:300,
    querySelectorAll:()=>[...rows.values()],prepend(){},
    set innerHTML(v){rows.clear()},get innerHTML(){return ''}};
  const ctx={console,db:{},msgUnsub:null,currentUser:{uid:'me'},
    document:{hidden:false,
      getElementById:id=>id==='page-chat'?{classList:{contains:()=>active}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>node(),querySelectorAll:()=>[],addEventListener:(n,f)=>events[n]=f},
    updateChatBannedState(){},chatColPath:id=>id,activeWorldContext:()=>worldVal,isValidWorldId:()=>true,
    collection:(...v)=>({collection:v}),doc:(...v)=>({document:v}),
    where:(...v)=>({where:v}),orderBy:(...v)=>({orderBy:v}),limit:n=>({limit:n}),
    documentId:()=>'__docid__',
    startAfter:(ts,id)=>({after:ts&&ts.toMillis?ts.toMillis():ts,afterS:ts&&ts.seconds,afterN:ts&&ts.nanoseconds,afterId:id}),
    startAt:(ts,...ids)=>({at:ts&&ts.toMillis?ts.toMillis():ts,atS:ts&&ts.seconds,atN:ts&&ts.nanoseconds,atId:ids[0],atArgs:ids.length+1}),
    query:(...v)=>({parts:v}),
    Timestamp:class{constructor(s,n){this.seconds=s;this.nanoseconds=n}
      toMillis(){return this.seconds*1000+this.nanoseconds/1e6} // كسرّي كفايربيز الحقيقي
      toDate(){return new Date(this.toMillis())}
      static fromMillis(ms){return new this(Math.floor(ms/1000),(ms-Math.floor(ms/1000)*1000)*1e6)}},
    openChatCache:()=>{const p=cacheMod.openChatCache(idb);return opts.wrapCache?opts.wrapCache(p):p},
    getDocs:q=>new Promise(resolve=>reads.push({q,resolve})),
    onSnapshot:(q,cb,error)=>{const l={q,cb,error,stopped:false};listeners.push(l);return()=>l.stopped=true},
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{rows.set('msg-'+id,{...node(),id:'msg-'+id,text:d.text});cb('today');ucb(d.uid)},
    _currentChatId:'public'};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(code,ctx);
  const cache=()=>cacheMod.openChatCache(idb);
  return {ctx,listeners,reads,events,rows,cache,setActive:v=>active=v,
    setUid:v=>{ctx.currentUser.uid=v},setWorld:v=>{worldVal=v}};
}
const doc=(n,time=n,data={})=>({id:String(n).padStart(3,'0'),
  data:()=>({createdAt:{toMillis:()=>time},uid:'other',text:'message '+n,...data}),exists:()=>true});
const rawDoc=(id,time,data={})=>({id,
  data:()=>({createdAt:{toMillis:()=>time},uid:'other',text:'message '+id,...data}),exists:()=>true});
/* مستند بطابع كامل الدقة (ثوانٍ + نانوثانية) وtoMillis كسرّي كفايربيز الحقيقي */
const tsFull=(sec,nano)=>({seconds:sec,nanoseconds:nano,
  toMillis:()=>sec*1000+nano/1e6,toDate:()=>new Date(sec*1000+nano/1e6)});
const docNano=(id,sec,nano,data={})=>({id,
  data:()=>({createdAt:tsFull(sec,nano),uid:'other',text:'message '+id,...data}),exists:()=>true});
const snapshot=(docs,changes=docs.map(doc=>({type:'added',doc})))=>
  ({docs,size:docs.length,empty:!docs.length,docChanges:()=>changes});

test('cold open seeds 20 once, stores them, and attaches only the tail listener',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(f.reads.length,1,'exactly one seed query');
  assert.ok(f.reads[0].q.parts.some(p=>p.limit===20),'seed is 20, not 40');
  assert.ok(f.reads[0].q.parts.some(p=>p.where&&p.where[2]==='w'),'seed is world-scoped');
  assert.ok(f.reads[0].q.parts.some(p=>p.orderBy&&p.orderBy[0]==='__docid__'&&p.orderBy[1]==='desc'),
    'seed order is composite: createdAt desc + documentId desc');
  const seed=Array.from({length:20},(_,i)=>doc(40-i));
  f.reads[0].resolve(snapshot(seed));await flush();await flush();
  assert.equal(f.rows.size,20,'seed rendered');
  assert.equal(f.listeners.length,1,'only the tail listener, no head listener');
  assert.ok(f.listeners[0].q.parts.some(p=>p.orderBy&&p.orderBy[0]==='createdAt'&&p.orderBy[1]==='asc'),'tail is ascending');
  assert.ok(f.listeners[0].q.parts.some(p=>p.orderBy&&p.orderBy[0]==='__docid__'&&p.orderBy[1]==='asc'),'tail has the id tiebreak');
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,40,'tail starts at the newest seeded timestamp');
  assert.equal(at.atId,undefined,'tail includes the whole tie group (composite cursor)');
  let cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.length,20,'seed stored in the device cache');
  f.listeners[0].cb(snapshot([doc(41)],[{type:'added',doc:doc(41)}]));await flush();
  assert.equal(f.rows.size,21,'new message appended live');
  cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.length,21,'live message stored too');
});

test('a message committed between the seed snapshot and the listener attach is delivered once',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  const seed=Array.from({length:20},(_,i)=>doc(40-i));
  f.reads[0].resolve(snapshot(seed));await flush();await flush();
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,40,'inclusive anchor at the seed newest: the gap window is covered');
  // رسالة بنفس مللي الحد (معرّف أكبر) + إعادة تسليم الحد نفسه + رسالة أحدث
  const gap=rawDoc('040b',40);
  f.listeners[0].cb(snapshot([doc(40),gap,doc(41)]));await flush();
  assert.equal(f.rows.size,22,'gap message shown, boundary duplicate suppressed');
  assert.ok(f.rows.has('msg-040b'),'same-millisecond gap message present');
  f.listeners[0].cb(snapshot([gap,doc(42)]));await flush();
  assert.equal(f.rows.size,23,'re-delivery never duplicates');
  const cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.length,23,'cache matches the store');
});

test('equal createdAt at the seed boundary: tie group re-delivered, nothing dropped or duplicated',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  const seed=Array.from({length:18},(_,i)=>doc(38-i)); // ts 21..38
  seed.push(doc(39,40),doc(40,40)); // تعادل عند الحد: نفس الطابع معرّفان
  f.reads[0].resolve(snapshot(seed));await flush();await flush();
  assert.equal(f.rows.size,20);
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,40);assert.equal(at.atId,undefined,'single-value cursor: real SDK rejects an empty documentId');
  f.listeners[0].cb(snapshot([doc(39,40),doc(40,40),doc(41)]));await flush();
  assert.equal(f.rows.size,21,'only the genuinely new message added');
});

test('warm open renders from the cache and probes once with a bounded page for any gap',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:30},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(f.reads.length,1,'one bounded catch-up probe, not an unbounded listener burst');
  assert.ok(f.reads[0].q.parts.some(p=>p.limit===50),'catch-up pages are bounded at 50');
  assert.ok(f.reads[0].q.parts.some(p=>p.orderBy&&p.orderBy[0]==='createdAt'&&p.orderBy[1]==='asc'),'catch-up ascending');
  const after=f.reads[0].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,30,'catch-up starts after the newest cached message');
  assert.equal(after.afterId,'030','composite cursor');
  f.reads[0].resolve(snapshot([]));await flush();await flush();
  assert.equal(f.rows.size,30,'rendered from the cache');
  assert.equal(f.listeners.length,1,'tail only');
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,30,'tail anchored at the newest cached message');
  f.listeners[0].cb(snapshot([doc(31)],[{type:'added',doc:doc(31)}]));await flush();
  assert.equal(f.rows.size,31);
});

test('a long gap is caught up in bounded pages, then the live listener covers the attach race',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:30},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  // غياب عن 120 رسالة: 50 + 50 + 20 — أبدًا دفعة واحدة غير محدودة
  assert.equal(f.reads.length,1);
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>doc(31+i))));await flush();await flush();
  assert.equal(f.reads.length,2,'full page: another bounded page follows');
  let after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,80);assert.equal(after.afterId,'080','cursor advanced to the page end');
  f.reads[1].resolve(snapshot(Array.from({length:50},(_,i)=>doc(81+i))));await flush();await flush();
  assert.equal(f.reads.length,3);
  f.reads[2].resolve(snapshot(Array.from({length:20},(_,i)=>doc(131+i))));await flush();await flush();
  assert.equal(f.reads.length,3,'partial page: caught up, no more probes');
  assert.equal(f.rows.size,150,'30 cached + 120 caught up');
  const cached=await (await f.cache()).loadTail('me','w',300);
  assert.equal(cached.length,150,'catch-up pages saved to the cache');
  assert.equal(f.listeners.length,1);
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,150,'listener attaches at the newest cursor reached');
  assert.equal(at.atId,undefined,'single-value cursor: real SDK rejects an empty documentId');
  // سباق الوصل: رسالة التزمت بين آخر صفحة ووصل المستمع + إعادة تسليم حد التعادل
  f.listeners[0].cb(snapshot([doc(150),doc(151)]));await flush();
  assert.equal(f.rows.size,151,'race message delivered, tie duplicate suppressed');
});

test('a createdAt change redraws only when the message order really changes',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  const before=f.rows.get('msg-040');
  // الأحدث يغيّر نانوه داخل نفس المللي ولا تغيّر ترتيبه: لا إعادة رسم
  f.listeners[0].cb(snapshot([],[{type:'modified',doc:docNano('040',0,40999999)}]));await flush();
  assert.equal(f.rows.get('msg-040'),before,'position unchanged: updated in place, no list rebuild');
  // 039 يقفز بعد 040: الترتيب تغيّر فعلًا → إعادة رسم
  const b39=f.rows.get('msg-039');
  f.listeners[0].cb(snapshot([],[{type:'modified',doc:docNano('039',0,41500000)}]));await flush();
  assert.notEqual(f.rows.get('msg-039'),b39,'real reorder redraws');
  const after1=f.rows.get('msg-039');
  f.listeners[0].cb(snapshot([],[{type:'modified',doc:docNano('039',0,41500000)}]));await flush();
  assert.equal(f.rows.get('msg-039'),after1,'identical re-delivery does not redraw');
});

test('sending: pending bubble is appended in place and the server confirmation updates it without a list rebuild',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  const others=[...f.rows.entries()].map(([k,v])=>[k,v]);
  const pending={id:'zz1',data:()=>({createdAt:null,uid:'me',text:'test'}),exists:()=>true};
  // رسالتي المعلّقة (createdAt=null): تُضاف في آخر القائمة بلا إعادة رسم
  f.listeners[0].cb(snapshot([pending],[{type:'added',doc:pending}]));await flush();
  const bubble=f.rows.get('msg-zz1');
  assert.ok(bubble,'optimistic bubble appears immediately');
  for(const [k,v] of others)assert.equal(f.rows.get(k),v,'existing bubbles untouched by the send: '+k);
  // تأكيد السيرفر بطابع مختلف عن وقت العميل: تحديث في المكان، نفس عقدة الفقاعة
  const confirmed={id:'zz1',data:()=>({createdAt:tsFull(99999,5),uid:'me',text:'test'}),exists:()=>true};
  f.listeners[0].cb(snapshot([confirmed],[{type:'modified',doc:confirmed}]));await flush();
  assert.equal(f.rows.get('msg-zz1'),bubble,'confirmation keeps the same bubble node');
  for(const [k,v] of others)assert.equal(f.rows.get(k),v,'no list rebuild on confirmation: '+k);
});

test('pending bubble confirmed with a server stamp older than a message that arrived meanwhile is moved to its true place',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  const pending={id:'zz2',data:()=>({createdAt:null,uid:'me',text:'t'}),exists:()=>true};
  f.listeners[0].cb(snapshot([pending],[{type:'added',doc:pending}]));await flush();
  const newer=doc(60,Date.now()+1e7); // ساعة العميل متأخرة: طابع رسالة غيري أحدث من وقت عميل المعلّقة ومن تأكيدها
  f.listeners[0].cb(snapshot([newer],[{type:'added',doc:newer}]));await flush();
  const b=f.rows.get('msg-zz2');
  const confirmed={id:'zz2',data:()=>({createdAt:tsFull(0,50e6),uid:'me',text:'t'}),exists:()=>true}; // 50ms < 60ms
  f.listeners[0].cb(snapshot([confirmed],[{type:'modified',doc:confirmed}]));await flush();
  assert.notEqual(f.rows.get('msg-zz2'),b,'out-of-place pending bubble is re-ordered by one redraw');
  const again={id:'zz2',data:()=>({createdAt:tsFull(0,50e6),uid:'me',text:'t'}),exists:()=>true};
  const b2=f.rows.get('msg-zz2');
  f.listeners[0].cb(snapshot([again],[{type:'modified',doc:again}]));await flush();
  assert.equal(f.rows.get('msg-zz2'),b2,'no further redraw');
});

test('a removed change never removes a message from the public tail, whatever the payload',async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  f.listeners[0].cb(snapshot([doc(41)]));await flush();
  f.listeners[0].cb(snapshot([doc(42)]));await flush();
  assert.equal(f.rows.size,22);
  // الحمولة القديمة داخل النافذة (حذف صريح): تبقى الرسالة
  f.listeners[0].cb(snapshot([],[{type:'removed',doc:doc(42)}]));await flush();
  assert.ok(f.rows.has('msg-042'),'removed with the old in-window payload keeps the message');
  // الحمولة الجديدة المنقولة (خرجت من النافذة): تبقى أيضًا — لا فرق بين الحالتين
  f.listeners[0].cb(snapshot([docNano('041',0,35000000)],[{type:'removed',doc:docNano('041',0,35000000)}]));await flush();
  assert.ok(f.rows.has('msg-041'),'removed with the new moved payload keeps the message');
  assert.equal(f.rows.size,22,'nothing is ever removed locally on a removed event');
  const cached=await (await f.cache()).loadTail('me','w',100);
  assert.ok(cached.some(d=>d.id==='041') && cached.some(d=>d.id==='042'),'the cache keeps both');
});

test('more than 50 messages in one millisecond: nanosecond cursors paginate without looping',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  // 10 مخزنة كلها عند نفس المللي (5000) بنانو متصاعد — المللي وحده لا يميّزها
  await cache.saveDocs('me','w',Array.from({length:10},(_,i)=>docNano(String(i+1).padStart(3,'0'),5,(i+1)*1000)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  let after=f.reads[0].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,5000.01,'same millisecond, fractional toMillis like real Firebase');
  assert.equal(after.afterS,5);assert.equal(after.afterN,10000,'cursor keeps the exact nanoseconds of cached doc 010');
  assert.equal(after.afterId,'010');
  // 50 رسالة أخرى عند نفس المللي: صفحة مكتملة تستوجب صفحة تالية
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>docNano(String(11+i).padStart(3,'0'),5,11000+i*1000))));await flush();await flush();
  assert.equal(f.reads.length,2);
  after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.afterS,5);assert.equal(after.afterN,60000,
    'cursor advanced to the exact nanoseconds of doc 060 — a millis-only cursor (nano=0) would re-return the same page forever');
  assert.equal(after.afterId,'060');
  f.reads[1].resolve(snapshot(Array.from({length:20},(_,i)=>docNano(String(61+i).padStart(3,'0'),5,61000+i*1000))));await flush();await flush();
  assert.equal(f.reads.length,2,'partial page: caught up, no loop');
  assert.equal(f.rows.size,80);
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.atS,5);assert.equal(at.atN,80000,'listener anchored at the exact nanoseconds reached');
  assert.equal(at.atId,undefined,'single-value cursor: real SDK rejects an empty documentId');
  f.listeners[0].cb(snapshot([docNano('080',5,80000),docNano('081',5,81000)]));await flush();
  assert.equal(f.rows.size,81,'tie re-delivery deduped, new message appended');
});

test('long gap with differing nanoseconds: bounded pages advance by full-precision cursors',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:5},(_,i)=>docNano('a0'+(i+1),7,(i+1)*100)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  const nano=k=>((k-1)%40+1)*1000+(k%7);
  const secOf=k=>8+Math.floor((k-1)/40);
  const gapDoc=k=>docNano('g'+String(k).padStart(3,'0'),secOf(k),nano(k));
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>gapDoc(i+1))));await flush();await flush();
  assert.equal(f.reads.length,2);
  let after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.afterS,secOf(50));assert.equal(after.afterN,nano(50),'page 2 starts after doc g050 at full precision');
  f.reads[1].resolve(snapshot(Array.from({length:50},(_,i)=>gapDoc(51+i))));await flush();await flush();
  assert.equal(f.reads.length,3);
  after=f.reads[2].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.afterS,secOf(100));assert.equal(after.afterN,nano(100),'page 3 starts after doc g100 at full precision');
  f.reads[2].resolve(snapshot(Array.from({length:20},(_,i)=>gapDoc(101+i))));await flush();await flush();
  assert.equal(f.reads.length,3,'partial page: caught up');
  assert.equal(f.rows.size,125);
  const cached=await (await f.cache()).loadTail('me','w',300);
  assert.equal(cached.length,125);
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.atS,secOf(120));assert.equal(at.atN,nano(120),'listener anchored at doc g120 full precision');
  f.listeners[0].cb(snapshot([gapDoc(120),docNano('g121',secOf(120),nano(120)+1)]));await flush();
  assert.equal(f.rows.size,126);
});

test('account switch during an awaited catch-up save discards the rest of the catch-up',async()=>{
  let releaseSave;const gate=new Promise(r=>{releaseSave=r});
  const f=await fixture({wrapCache:async p=>{const api=await p;return api&&{...api,
    saveDocs:(a,w,docs,cap)=>docs.length===50?gate.then(()=>api.saveDocs(a,w,docs,cap)):api.saveDocs(a,w,docs,cap)}}});
  await (await f.cache()).saveDocs('me','w',Array.from({length:10},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(f.rows.size,10,'cache painted before the probe returned');
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>doc(11+i))));await flush();
  f.setUid('other'); // التبديل أثناء انتظار حفظ الصفحة
  releaseSave();await flush();await flush();
  assert.equal(f.reads.length,1,'no further catch-up page for the old session');
  assert.equal(f.listeners.length,0,'no listener attached by the old session');
  assert.equal(f.rows.size,10,'nothing drawn after the switch');
});

test('a late failed catch-up save cannot disable the cache of the next session',async()=>{
  let rejectSave;const gate=new Promise((_,rej)=>{rejectSave=rej});
  const f=await fixture({wrapCache:async p=>{const api=await p;return api&&{...api,
    saveDocs:(a,w,docs,cap)=>docs.length===50?gate:api.saveDocs(a,w,docs,cap)}}});
  await (await f.cache()).saveDocs('me','w',Array.from({length:10},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>doc(11+i))));await flush();
  f.setUid('other');
  rejectSave(new Error('late failure'));await flush();await flush();
  // جلسة جديدة لحساب آخر: لو عطّل الفشل المتأخر الكاش لاشترت بذرة 20 بدل فحص اللحاق
  await (await f.cache()).saveDocs('other','w',Array.from({length:8},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  const probe=f.reads[1];
  assert.ok(probe,'the next session still uses its cache');
  assert.ok(probe.q.parts.some(p=>p.limit===50),'catch-up probe (50), not a fresh 20-seed');
  assert.ok(probe.q.parts.some(p=>p.orderBy&&p.orderBy[0]==='createdAt'&&p.orderBy[1]==='asc'),'ascending catch-up');
  probe.resolve(snapshot([]));await flush();await flush();
  assert.equal(f.rows.size,8,'the other account renders its own cache');
});

test('scrolling up serves cached pages at 0 reads, then buys 10-message pages once',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:70},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush(); // فحص اللحاق: لا فجوة
  assert.equal(f.rows.size,60,'renders the newest 60 from cache');
  const older1=f.ctx._loadOlderMessages('public');await flush();await flush();await older1;
  assert.equal(f.reads.length,1,'older page from cache: no Firestore read beyond the probe');
  assert.equal(f.rows.size,70);
  const older2=f.ctx._loadOlderMessages('public');await flush();await flush();
  assert.equal(f.reads.length,2,'cache exhausted: one page query');
  assert.ok(f.reads[1].q.parts.some(p=>p.limit===10),'older pages are 10');
  assert.ok(f.reads[1].q.parts.some(p=>p.orderBy&&p.orderBy[0]==='__docid__'&&p.orderBy[1]==='desc'),'page order composite');
  const after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,1,'page starts after the oldest stored timestamp');
  assert.equal(after.afterId,'001','composite cursor carries the boundary id');
  f.reads[1].resolve(snapshot([]));await older2;
});

test('a partial cache page moves the Firestore boundary past what the cache served',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:65},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush(); // فحص اللحاق
  assert.equal(f.rows.size,60);
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();
  assert.equal(f.reads.length,2,'cache served only 5: Firestore buys the rest');
  assert.ok(f.reads[1].q.parts.some(p=>p.limit===5),'only the missing remainder is bought');
  const after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,1,'boundary is the oldest message after merging the cache');
  assert.equal(after.afterId,'001','cache-served messages are never re-read');
  f.reads[1].resolve(snapshot([doc(-4,-4),doc(-3,-3),doc(-2,-2),doc(-1,-1),doc(0,0)]));await older;
  assert.equal(f.rows.size,70);
});

test('edits and soft deletes inside the live window update the store and the cache; removed events are kept by design',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:20},(_,i)=>doc(i+21)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush(); // فحص اللحاق
  f.listeners[0].cb(snapshot([],[{type:'modified',doc:doc(40,40,{deleted:true})}]));await flush();
  let cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.find(d=>d.id==='040').data().deleted,true,'soft delete reaches the cache');
  // حذف صريح خارج التطبيق (removed) لا يُحذف محليًا — ركود مقبول حتى إخلاء السقف
  f.listeners[0].cb(snapshot([],[{type:'removed',doc:doc(40,40,{deleted:true})}]));await flush();
  assert.equal(f.rows.has('msg-040'),true,'a removed event never removes the row');
  cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.some(d=>d.id==='040'),true,'nor the cache entry');
});

test('hide and resume re-reads nothing: cache render plus one tail listener',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:20},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush();
  assert.equal(f.reads.length,1,'open buys one bounded catch-up probe');
  f.ctx.document.hidden=true;f.events.visibilitychange();
  assert.equal(f.listeners[0].stopped,true,'tail listener stops when hidden');
  f.ctx.document.hidden=false;f.events.visibilitychange();await flush();await flush();
  f.reads[1].resolve(snapshot([]));await flush();await flush();
  assert.equal(f.listeners.length,2,'tail re-attached on resume');
  assert.equal(f.reads.length,2,'resume buys one probe, no seed and no pages');
  assert.equal(f.rows.size,20,'cache re-rendered');
});

test('account switch during the cache stage aborts before any read, store, or draw',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:30},(_,i)=>doc(i+1)));await flush();
  const started=f.ctx.startChatListener('public');
  f.setUid('other'); // تبديل الحساب قبل انتهاء الانتظارات
  await started;await flush();await flush();
  assert.equal(f.reads.length,0,'no seed bought for the old account');
  assert.equal(f.rows.size,0,'nothing drawn');
  assert.equal(f.listeners.length,0,'no listener attached');
});

test('world switch during the seed query discards the result entirely',async()=>{
  const f=await fixture();
  const started=f.ctx.startChatListener('public');
  await flush();await flush();
  assert.equal(f.reads.length,1,'seed in flight');
  f.setWorld('w2');
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));
  await started;await flush();await flush();
  assert.equal(f.rows.size,0,'stale seed not drawn');
  assert.equal(f.listeners.length,0,'no listener from the old world');
  const cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.length,0,'stale seed not stored');
});

test('account switch during an older-page purchase discards the page',async()=>{
  const f=await fixture();
  const cache=await f.cache();
  await cache.saveDocs('me','w',Array.from({length:65},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush(); // فحص اللحاق
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();
  assert.equal(f.reads.length,2,'page purchase in flight');
  f.setUid('other');
  f.reads[1].resolve(snapshot([doc(-1,-1)]));await older;await flush();
  assert.equal(f.rows.size,60,'stale page never drawn (still the first render)');
  const cached=await (await f.cache()).loadTail('me','w',100);
  assert.equal(cached.length,65,'stale page never stored');
});

test('IndexedDB opens then fails reads: no-cache fallback — seed, tail and pages from Firestore, no more cache ops',async()=>{
  const ops=[];
  const f=await fixture({idb:{fail:op=>op==='cursor',onOp:op=>ops.push(op)}});
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(ops.filter(o=>o==='cursor').length,1,'one failed cache read attempt');
  assert.equal(f.reads.length,1,'cache read failure falls back to the normal Firestore seed');
  assert.ok(f.reads[0].q.parts.some(p=>p.limit===20),'seed is the last 20');
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  assert.equal(f.rows.size,20,'last 20 messages appear from Firestore');
  assert.equal(f.listeners.length,1,'tail listener attached');
  const at=f.listeners[0].q.parts.find(p=>p.at!==undefined);
  assert.equal(at.at,40,'tail anchored at the newest server doc, never Date.now()');
  assert.equal(at.atId,undefined,'single-value cursor: real SDK rejects an empty documentId');
  f.listeners[0].cb(snapshot([doc(41)],[{type:'added',doc:doc(41)}]));await flush();
  assert.equal(f.rows.size,21,'live tail works');
  const opsAfterOpen=ops.length;
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();
  assert.equal(f.reads.length,2,'scroll still buys a page from Firestore');
  const after=f.reads[1].q.parts.find(p=>p.after!==undefined);
  assert.equal(after.after,21);assert.equal(after.afterId,'021','composite page cursor');
  f.reads[1].resolve(snapshot(Array.from({length:10},(_,i)=>doc(20-i,20-i))));await older;await flush();
  assert.equal(f.rows.size,31,'page rendered');
  assert.equal(ops.length,opsAfterOpen,'no cache operations after the failure');
});

test('a failed cache write disables cache ops only: seed, tail and pages stay live',async()=>{
  const ops=[];
  const f=await fixture({idb:{fail:op=>op==='put',onOp:op=>ops.push(op)}});
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));
  await flush();await flush();
  assert.equal(f.rows.size,20,'seed rendered; only the cache write failed');
  f.listeners[0].cb(snapshot([doc(41)],[{type:'added',doc:doc(41)}]));await flush();
  assert.equal(f.rows.size,21,'tail keeps delivering live');
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();
  assert.equal(f.reads.length,2,'pages still bought from Firestore');
  f.reads[1].resolve(snapshot(Array.from({length:10},(_,i)=>doc(20-i,20-i))));await older;await flush();
  assert.equal(f.rows.size,31);
  const opsAfterFailure={put:ops.filter(o=>o==='put').length,cursor:ops.filter(o=>o==='cursor').length};
  f.ctx.document.hidden=true;f.events.visibilitychange();
  f.ctx.document.hidden=false;f.events.visibilitychange();await flush();await flush();
  assert.equal(f.reads.length,3,'resume re-seeds from Firestore (no-cache path)');
  assert.equal(ops.filter(o=>o==='put').length,opsAfterFailure.put,'no cache writes after the failure');
  assert.equal(ops.filter(o=>o==='cursor').length,opsAfterFailure.cursor,'no cache reads after the failure');
});
