/* Builds every public-chat query with the REAL Firestore SDK (not a mock).
   A mock accepted startAt(ts, "") and shipped a listener that the real SDK refuses
   to construct. Set FIREBASE_SDK_DIR to a dir with node_modules/firebase@10.12.0;
   REQUIRE_REAL_SDK=1 makes a missing SDK a failure instead of a skip. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('path');
const {createRequire}=require('node:module');
const {makeFakeIDB}=require('./_fake-idb.cjs');
let fb=null,fa=null;
for(const dir of [process.env.FIREBASE_SDK_DIR,path.join(__dirname,'..'),'/tmp/fbtest'].filter(Boolean)){
  try{const r=createRequire(path.join(dir,'x.js'));fb=r('firebase/firestore');fa=r('firebase/app');break}catch(e){}
}
const skip=!fb&&process.env.REQUIRE_REAL_SDK!=='1'?'firebase SDK not installed':false;
const code=fs.readFileSync(path.join(__dirname,'../js/chat-listener.js'),'utf8')
  .replace(/import[\s\S]*?from "[^"]+";/g,'');
const cachePath=path.join(__dirname,'../js/chat-cache.js');
const flush=()=>new Promise(r=>setTimeout(r,0));

async function fixture(hooks={}){
  assert.ok(fb,'REQUIRE_REAL_SDK=1 but the firebase SDK could not be loaded');
  const db=fb.getFirestore(fa.initializeApp({projectId:'demo-real-sdk',apiKey:'x'},'t'+Math.random()));
  const listeners=[],reads=[],errors=[],rows=new Map();
  const idb=makeFakeIDB({});const cacheMod=await import(cachePath);
  const node=()=>({style:{},classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),querySelector:()=>null,appendChild(){},
    remove(){rows.delete(this.id)},isConnected:true});
  let html='';
  const container={...node(),scrollHeight:0,scrollTop:0,clientHeight:300,
    querySelectorAll:()=>[...rows.values()],prepend(){},
    set innerHTML(v){html=v;rows.clear()},get innerHTML(){return html}};
  const ctx={console:{...console,error:(...a)=>errors.push(a),warn(){}},db,msgUnsub:null,currentUser:{uid:'me'},
    document:{hidden:false,
      getElementById:id=>id==='page-chat'?{classList:{contains:()=>true}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>node(),querySelectorAll:()=>[],addEventListener(){}},
    updateChatBannedState(){},chatColPath:id=>id,activeWorldContext:()=>'w',isValidWorldId:()=>true,
    collection:fb.collection,doc:fb.doc,where:fb.where,orderBy:fb.orderBy,limit:fb.limit,
    documentId:fb.documentId,Timestamp:fb.Timestamp,
    startAfter:fb.startAfter,startAt:hooks.startAt||fb.startAt,
    query:fb.query,
    openChatCache:()=>cacheMod.openChatCache(idb),
    getDocs:q=>new Promise(resolve=>reads.push({q,resolve})),
    onSnapshot:(q,cb,err)=>{if(hooks.onSnapshot)hooks.onSnapshot(q,listeners.length);
      const l={q,cb,err};listeners.push(l);return()=>{}},
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{rows.set('msg-'+id,{...node(),id:'msg-'+id});cb('today');ucb(d.uid)},
    _currentChatId:'public'};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(code,ctx);
  return {ctx,listeners,reads,errors,rows,container,cache:()=>cacheMod.openChatCache(idb)};
}
const doc=(n,sec=1000+n,nano=0)=>({id:String(n).padStart(3,'0'),
  data:()=>({createdAt:new fb.Timestamp(sec,nano),uid:'other',text:'m'+n}),exists:()=>true});
const snapshot=docs=>({docs,size:docs.length,empty:!docs.length,
  docChanges:()=>docs.map(doc=>({type:'added',doc}))});
const isRealQuery=q=>q&&q.type==='query'&&q._query&&q.firestore;
const spec=q=>q._query; // internal query spec of the real SDK

test('the real SDK rejects an empty documentId cursor (the shipped bug); single-value cursor is accepted',{skip},()=>{
  const db=fb.getFirestore(fa.initializeApp({projectId:'demo-x',apiKey:'x'},'pin'));
  const base=()=>[fb.collection(db,'publicChat'),fb.where('worldId','==','w'),
    fb.orderBy('createdAt','asc'),fb.orderBy(fb.documentId(),'asc')];
  assert.throws(()=>fb.query(...base(),fb.startAt(new fb.Timestamp(5,1),'')),/invalid|documentId/i);
  const q=fb.query(...base(),fb.startAt(new fb.Timestamp(5,1)));
  assert.equal(spec(q).startAt.inclusive,true);assert.equal(spec(q).startAt.position.length,1);
});

test('cold open: seed and tail queries construct with the real SDK; tail is inclusive and single-valued',{skip},async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(f.reads.length,1);assert.ok(isRealQuery(f.reads[0].q),'seed is a real Query');
  assert.equal(spec(f.reads[0].q).limit,20);
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  assert.deepEqual(f.errors,[],'no swallowed errors');
  assert.equal(f.listeners.length,1,'tail listener attached');
  assert.ok(isRealQuery(f.listeners[0].q));
  const sa=spec(f.listeners[0].q).startAt;
  assert.equal(sa.inclusive,true,'tie group inclusive');assert.equal(sa.position.length,1);
  assert.equal(sa.position[0].timestampValue.seconds,String(1040),'anchored at the newest createdAt');
  assert.equal(f.rows.size,20);
});

test('warm open: catch-up pages (50, composite startAfter) and the tail construct with the real SDK',{skip},async()=>{
  const f=await fixture();
  await (await f.cache()).saveDocs('me','w',Array.from({length:5},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  assert.equal(f.reads.length,1);assert.ok(isRealQuery(f.reads[0].q));
  const q=spec(f.reads[0].q);assert.equal(q.limit,50);
  assert.equal(q.startAt.inclusive,false,'startAfter is exclusive');
  assert.equal(q.startAt.position.length,2,'composite cursor: createdAt + document id');
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>doc(6+i))));await flush();await flush();
  assert.equal(f.reads.length,2,'second page after a full page');
  assert.ok(isRealQuery(f.reads[1].q));
  f.reads[1].resolve(snapshot([doc(56)]));await flush();await flush();
  assert.deepEqual(f.errors,[],'no swallowed errors');
  assert.equal(f.listeners.length,1);assert.ok(isRealQuery(f.listeners[0].q));
  assert.equal(spec(f.listeners[0].q).startAt.position.length,1);
  assert.equal(f.rows.size,56);
});

test('scroll up: the older-page purchase constructs with the real SDK',{skip},async()=>{
  const f=await fixture();
  await (await f.cache()).saveDocs('me','w',Array.from({length:5},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot([]));await flush();await flush();
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();await flush();
  assert.equal(f.reads.length,2,'cache has nothing older: one Firestore page');
  const q=f.reads[1].q;assert.ok(isRealQuery(q));
  assert.equal(spec(q).limit,10);assert.equal(spec(q).startAt.position.length,2);
  f.reads[1].resolve(snapshot([]));await older;
  assert.deepEqual(f.errors,[]);
});

test('tail construction failure is not swallowed: logged, bounded live fallback attached',{skip},async()=>{
  // أي استثناء من بناء استعلام الذيل (مثل الذي أسقط الإصدار السابق)
  const f=await fixture({startAt:()=>{throw new Error('INVALID_ARGUMENT simulated')}});
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  assert.ok(f.errors.some(e=>String(e[0]).includes('public tail')),'failure logged, not silent');
  assert.equal(f.listeners.length,1,'fallback live listener attached instead of none');
  const q=f.listeners[0].q;assert.ok(isRealQuery(q));
  assert.equal(spec(q).limit,20,'fallback is bounded');
  f.listeners[0].cb(snapshot([doc(41)]));await flush();
  assert.equal(f.rows.size,21,'sent messages still appear live through the fallback');
});

test('tail listener error from the server falls back; fallback failure is shown to the user',{skip},async()=>{
  const f=await fixture({onSnapshot:(q,i)=>{if(i===1)throw new Error('fallback down')}});
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  assert.equal(f.listeners.length,1);
  f.listeners[0].err(new Error('permission-denied simulated'));await flush();
  assert.ok(f.errors.some(e=>String(e[0]).includes('public tail')));
  assert.ok(f.errors.some(e=>String(e[0]).includes('public live fallback')),'fallback failure logged');
  assert.equal(f.rows.size,20,'cached/seeded messages stay');
});

/* كل شكل استعلام يمر على الشات العام لازم يكون له فهرس معلن في firestore.indexes.json
   (أي شكل جديد بلا فهرس ينكسر الاختبار قبل الإنتاج؛ الفهرس نفسه يُنشأ يدويًا ويُسجَّل هنا). */
function shapeOf(q){const s=spec(q);
  const eq=(s.filters||[]).map(f=>f.field.segments.join('.')+f.op);
  const ord=(s.explicitOrderBy||[]).map(o=>o.field.segments.join('.')+':'+o.dir);
  return {eq,ord};}
function indexShapes(){
  const j=JSON.parse(fs.readFileSync(path.join(__dirname,'../firestore.indexes.json'),'utf8'));
  return j.indexes.filter(i=>i.collectionGroup==='messages').map(i=>i.fields.map(f=>f.fieldPath+':'+(f.order==='ASCENDING'?'asc':'desc')));
}
function served(shape){
  // where worldId == w + orderBy createdAt <dir> (+ documentId <same dir>): خدمه فهرس (worldId ASC, createdAt <dir>)
  const ord=shape.ord.filter(o=>!o.startsWith('__name__'));
  const nameDirOk=shape.ord.filter(o=>o.startsWith('__name__')).every(o=>o.split(':')[1]===ord.at(-1)?.split(':')[1]);
  const want=['worldId:asc',...ord.map(o=>o.replace('createdAt.','createdAt'))];
  return nameDirOk&&shape.eq.length===1&&shape.eq[0].startsWith('worldId')&&
    indexShapes().some(ix=>JSON.stringify(ix)===JSON.stringify(want));
}
test('every public-chat query shape (seed, catch-up, tail, older pages, fallback) is served by a declared index',{skip},async()=>{
  const f=await fixture();
  await (await f.cache()).saveDocs('me','w',Array.from({length:5},(_,i)=>doc(i+1)));await flush();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:50},(_,i)=>doc(6+i))));await flush();await flush();
  f.reads[1].resolve(snapshot([doc(56)]));await flush();await flush();
  const older=f.ctx._loadOlderMessages('public');await flush();await flush();await flush();
  const qs=[...f.reads.map(r=>r.q),...f.listeners.map(l=>l.q)];
  assert.ok(qs.length>=4);
  for(const q of qs){const sh=shapeOf(q);assert.ok(served(sh),'no declared index for '+JSON.stringify(sh));}
  f.reads.at(-1).resolve(snapshot([]));await older;
  // the tail (ascending) needs the ascending index declared in the repo
  assert.ok(indexShapes().some(ix=>JSON.stringify(ix)===JSON.stringify(['worldId:asc','createdAt:asc'])),'ascending tail index declared');
});

test('the live fallback query (after a tail error) is also served by a declared index and builds with the real SDK',{skip},async()=>{
  const f=await fixture();
  await f.ctx.startChatListener('public');await flush();await flush();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await flush();await flush();
  assert.equal(f.listeners.length,1);
  f.listeners[0].err(new Error('simulated tail failure'));await flush();await flush();
  assert.equal(f.listeners.length,2,'fallback listener attached');
  assert.ok(isRealQuery(f.listeners[1].q));
  const sh=shapeOf(f.listeners[1].q);assert.ok(served(sh),'fallback shape has a declared index: '+JSON.stringify(sh));
  assert.equal(spec(f.listeners[1].q).limit,20);
});
