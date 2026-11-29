const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');
const {makeFakeIDB}=require('./_fake-idb.cjs');
const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'..','js/app/k-usercache-publicid.js'),'utf8');
const a=html.indexOf('let _worldUsersCache ='),b=html.indexOf('window._getWorldUsers = _getWorldUsers;',a);
const code=html.slice(a,b);
const ts=(s,n=0)=>({seconds:s,nanoseconds:n,toMillis:()=>s*1000+Math.floor(n/1e6),toDate:()=>new Date(s*1000)});
function make(opts={}){
 const server={users:[{id:'owner',worldId:'__',name:'Owner',role:'owner',createdAt:ts(1)}]};
 const reads={fullFail:false,docs:0,count:0,full:0,delta:0,probe:0};
 const idb=opts.idb||makeFakeIDB();
 const world={w:'w1'};
 const clock={t:1800000000000};const ctx={console,Date:{now:()=>clock.t},JSON,Promise,Set,Array,Object,Math,Error,RegExp,setTimeout,
  window:{currentUser:{uid:'me'},activeWorldContext:()=>world.w,isOwner:()=>!!opts.owner},db:{},OWNER_UID:'owner',CACHE_TTL_MS:300000,_userCache:{},indexedDB:idb,IDBKeyRange:globalThis.IDBKeyRange,
  Timestamp:function(s,n){return ts(s,n)},
  collection:()=>({}),where:(f,o,v)=>({where:[f,o,v]}),orderBy:f=>({orderBy:f}),documentId:()=>'__name__',startAfter:(t,id)=>({startAfter:t,id}),query:(c,...q)=>q,doc:(d,c,id)=>({id}),
  getDoc:async ref=>{reads.docs++;const u=server.users.find(x=>x.id===ref.id);return{exists:()=>!!u,id:ref.id,data:()=>({...u})}},
  getCountFromServer:async q=>{reads.count++;reads.probe++;if(opts.probeFail)throw Object.assign(Error('offline'),{code:'unavailable'});const w=q[0].where[2];return{data:()=>({count:server.users.filter(u=>u.worldId===w).length})}},
  getDocs:async q=>{const w=q[0].where[2];const delta=q.find(x=>x.startAfter);let list=server.users.filter(u=>u.worldId===w);
   if(delta){if(opts.noIndex)throw Object.assign(Error('The query requires an index'),{code:'failed-precondition'});reads.delta++;const t=delta.startAfter;list=list.filter(u=>u.createdAt&&(u.createdAt.seconds>t.seconds||(u.createdAt.seconds===t.seconds&&(u.createdAt.nanoseconds>t.nanoseconds||(u.createdAt.nanoseconds===t.nanoseconds&&u.id>delta.id)))));list.sort((x,y)=>x.createdAt.seconds-y.createdAt.seconds)}else{if(opts.fullFail&&opts.fullFail())throw Object.assign(Error('offline'),{code:'unavailable'});reads.full++}
   reads.docs+=list.length;return{docs:list.map(u=>({id:u.id,data:()=>({...u})}))}}};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 // after the first call memory cache blocks; tests clear it to simulate reload
 const reload=()=>{ctx.eval?0:0;vm.runInContext('_worldUsersCache=null;_worldUsersCacheTs=0;_userCache={}',ctx)};
 return{ctx,server,reads,reload,world,idb,clock};
}
const add=(s,id,t,extra={})=>s.users.push({id,worldId:'w1',name:id,createdAt:ts(t),...extra});
const names=l=>l.map(u=>u.id).sort().join(',');
test('cold read once, then reload within 10 min costs 0 reads',async()=>{
 const t=make();add(t.server,'a',10);add(t.server,'b',20);
 const l1=await t.ctx._getWorldUsers();assert.equal(names(l1),'a,b,owner');const r=t.reads.docs;assert.equal(r,3);
 for(let i=0;i<5;i++){t.reload();const l=await t.ctx._getWorldUsers();assert.equal(names(l),'a,b,owner')}
 assert.equal(t.reads.docs,r);assert.equal(t.reads.count,0);
 assert.equal(typeof (await t.ctx._getWorldUsers())[0].createdAt?.toMillis,'function');
});
test('after 10 min: unchanged = exactly 1 probe read, no member reads',async()=>{
 const t=make();add(t.server,'a',10);await t.ctx._getWorldUsers();const r=t.reads.docs;
 later(t,11);const l=await t.ctx._getWorldUsers();assert.equal(names(l),'a,owner');assert.equal(t.reads.count,1);assert.equal(t.reads.docs,r);
});
function later(t,min){t.clock.t+=min*60000;t.reload()}
test('new member = 1 probe + 1 member read, saved: next time 0',async()=>{
 const t=make();add(t.server,'a',10);await t.ctx._getWorldUsers();const r=t.reads.docs;
 add(t.server,'new',30);later(t,11);const l=await t.ctx._getWorldUsers();assert.equal(names(l),'a,new,owner');
 assert.equal(t.reads.count,1);assert.equal(t.reads.delta,1);assert.equal(t.reads.docs,r+1);assert.equal(t.reads.full,1);
 later(t,1);assert.equal(names(await t.ctx._getWorldUsers()),'a,new,owner');assert.equal(t.reads.docs,r+1);assert.equal(t.reads.count,1);// within 10 min of the last check
 later(t,11);await t.ctx._getWorldUsers();assert.equal(t.reads.docs,r+1);assert.equal(t.reads.count,2);// probe only
});
test('missing index: new member falls back to one full world read, still correct',async()=>{
 const t=make({noIndex:true});add(t.server,'a',10);await t.ctx._getWorldUsers();add(t.server,'new',30);later(t,11);
 assert.equal(names(await t.ctx._getWorldUsers()),'a,new,owner');assert.equal(t.reads.full,2);
 later(t,11);await t.ctx._getWorldUsers();assert.equal(t.reads.full,2);// no loop: count matches now
});
test('member removed or moved: full refill; no refill loop afterwards',async()=>{
 const t=make();add(t.server,'a',10);add(t.server,'b',20);await t.ctx._getWorldUsers();
 t.server.users=t.server.users.filter(u=>u.id!=='a');later(t,11);assert.equal(names(await t.ctx._getWorldUsers()),'b,owner');assert.equal(t.reads.full,2);
 add(t.server,'old-moved',5);later(t,11);assert.equal(names(await t.ctx._getWorldUsers()),'b,old-moved,owner');assert.equal(t.reads.full,3);// older createdAt: delta finds none -> full
 later(t,11);await t.ctx._getWorldUsers();assert.equal(t.reads.full,3);
});
test('member without createdAt: reconciles by full refill once, not on every probe',async()=>{
 const t=make();add(t.server,'a',10);await t.ctx._getWorldUsers();t.server.users.push({id:'nocreated',worldId:'w1',name:'x'});
 later(t,11);assert.equal(names(await t.ctx._getWorldUsers()),'a,nocreated,owner');assert.equal(t.reads.full,2);later(t,11);await t.ctx._getWorldUsers();assert.equal(t.reads.full,2);
});
test('probe fails offline: device copy is served, nothing thrown',async()=>{
 const t=make({probeFail:true});add(t.server,'a',10);await t.ctx._getWorldUsers();later(t,11);assert.equal(names(await t.ctx._getWorldUsers()),'a,owner');
});
test('weekly full refresh',async()=>{
 const t=make();add(t.server,'a',10);await t.ctx._getWorldUsers();later(t,8*24*60);await t.ctx._getWorldUsers();assert.equal(t.reads.full,2);
});
test('accounts and worlds never mix on one device',async()=>{
 const t=make();add(t.server,'a',10);t.server.users.push({id:'z',worldId:'w2',name:'z',createdAt:ts(5)});await t.ctx._getWorldUsers();
 t.world.w='w2';t.reload();assert.equal(names(await t.ctx._getWorldUsers()),'owner,z');
 t.world.w='w1';t.ctx.window.currentUser={uid:'other'};t.reload();const r=t.reads.full;await t.ctx._getWorldUsers();assert.equal(t.reads.full,r+1);
});
test('email is not stored on a device unless the viewer is the owner',async()=>{
 const t=make();add(t.server,'a',10,{email:'a@x'});const l=await t.ctx._getWorldUsers();assert.equal(l.find(u=>u.id==='a').email,'a@x');t.reload();assert.equal((await t.ctx._getWorldUsers()).find(u=>u.id==='a').email,undefined);
 const o=make({owner:true});add(o.server,'a',10,{email:'a@x'});await o.ctx._getWorldUsers();o.reload();assert.equal((await o.ctx._getWorldUsers()).find(u=>u.id==='a').email,'a@x');
});
test('broken IndexedDB falls back to the plain full read, no throw',async()=>{
 const t=make({idb:{open(){throw Error('denied')}}});add(t.server,'a',10);assert.equal(names(await t.ctx._getWorldUsers()),'a,owner');
});
test('dead whole-collection reader is gone',()=>{assert.ok(!html.includes('_getAllUsers'))});

test('owner newer than every member does not break the new-member path (cursor is world-only)',async()=>{
 const t=make();t.server.users[0].createdAt=ts(1000);add(t.server,'a',10);await t.ctx._getWorldUsers();add(t.server,'new',200);later(t,11);
 assert.equal(names(await t.ctx._getWorldUsers()),'a,new,owner');assert.equal(t.reads.full,1);assert.equal(t.reads.delta,1);
});
test('members sharing the newest createdAt: the next one is still found by the delta (id tie-break)',async()=>{
 const t=make();add(t.server,'a',10);add(t.server,'b',10);await t.ctx._getWorldUsers();add(t.server,'c',10);later(t,11);
 assert.equal(names(await t.ctx._getWorldUsers()),'a,b,c,owner');assert.equal(t.reads.full,1);assert.equal(t.reads.delta,1);
});
test('weekly full refresh failing offline serves the device copy and retries next time',async()=>{
 let fail=false;const t=make({fullFail:()=>fail});add(t.server,'a',10);await t.ctx._getWorldUsers();fail=true;later(t,8*24*60);
 assert.equal(names(await t.ctx._getWorldUsers()),'a,owner');fail=false;later(t,1);assert.equal(names(await t.ctx._getWorldUsers()),'a,owner');assert.equal(t.reads.full,2);
});
test('switching world while the probe is in flight never publishes the old world',async()=>{
 const t=make();add(t.server,'a',10);await t.ctx._getWorldUsers();later(t,11);
 const orig=t.ctx.getCountFromServer;t.ctx.getCountFromServer=async q=>{t.world.w='w2';return orig(q)};
 await assert.rejects(t.ctx._getWorldUsers(),/context changed/);
});
test('stored cursor is the last member in (createdAt, id) order; owner excluded',async()=>{
 const t=make();t.server.users[0].createdAt=ts(1000);add(t.server,'b',10);add(t.server,'a',10);add(t.server,'c',5);await t.ctx._getWorldUsers();
 const m=await vm.runInContext('_mLoad("me","w1")',t.ctx);assert.deepEqual(JSON.parse(JSON.stringify(m.meta.newest)),[10,0,'b']);
});
test('account switch during the first full read: nothing published, nothing saved for the new account',async()=>{
 const t=make();add(t.server,'a',10);const orig=t.ctx.getDocs;t.ctx.getDocs=async q=>{t.ctx.window.currentUser={uid:'other'};return orig(q)};
 await assert.rejects(t.ctx._getWorldUsers(),/context changed/);t.ctx.getDocs=orig;
 assert.equal(await vm.runInContext('_mLoad("other","w1")',t.ctx),null);assert.equal(await vm.runInContext('_mLoad("me","w1")',t.ctx),null);
});
test('every Firestore function the members cache calls is imported at the top of the module',()=>{
 const imp=/import \{([^}]*)\} from "https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-firestore\.js"/.exec(html)[1].split(',').map(x=>x.trim());
 for(const n of ['collection','doc','getCountFromServer','getDoc','documentId','getDocs','orderBy','query','startAfter','Timestamp','where'])assert.ok(imp.includes(n),n);
});
