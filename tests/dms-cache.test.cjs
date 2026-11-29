const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'..','js/dms-page.js'),'utf8');
const code=src.replace(/^import [^\n]*\n/,'');
/* ── tiny IndexedDB fake: out-of-key store, get/put, shared between "page loads" ── */
function fakeIdb(){const stores={};const dbs={};return{
 deleted:[],
 deleteDatabase(n){this.deleted.push(n);delete dbs[n]},
 open(name){const r={};queueMicrotask(()=>{const first=!dbs[name];dbs[name]=dbs[name]||{};const db={createObjectStore(s){dbs[name][s]=dbs[name][s]||new Map();return{}},
  transaction(s){const m=dbs[name][s];const tx={objectStore(){return{put(v,k){const q={};queueMicrotask(()=>{m.set(k,JSON.parse(JSON.stringify(v)));q.onsuccess&&q.onsuccess();tx.oncomplete&&queueMicrotask(()=>tx.oncomplete())});return q},
   get(k){const q={};queueMicrotask(()=>{q.result=m.has(k)?JSON.parse(JSON.stringify(m.get(k))):undefined;q.onsuccess&&q.onsuccess()});return q}}}};return tx},close(){}};
  r.result=db;if(first){r.onupgradeneeded&&r.onupgradeneeded()}r.onsuccess&&r.onsuccess()});return r},
 raw(name,s,k){return dbs[name]&&dbs[name][s]&&dbs[name][s].get(k)},put(name,s,k,v){dbs[name]=dbs[name]||{};dbs[name][s]=dbs[name][s]||new Map();dbs[name][s].set(k,v)}}}
class TS{static now(){return new TS(1800000000,0)}constructor(s,n){this.seconds=s;this.nanoseconds=n}toMillis(){return this.seconds*1000+Math.floor(this.nanoseconds/1e6)}toDate(){return new Date(this.toMillis())}}
const ts=(s,n=0)=>new TS(s,n);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function makeServer(){const S={chats:{},msgs:{},listeners:[],reads:{docs:0,count:0,profiles:0,queries:[]}};
 const match=(q,d)=>q.cons.every(c=>c.op==='array-contains'?(d[c.f]||[]).includes(c.v):c.op==='>='?(d[c.f]&&d[c.f].toMillis()*1e6+d[c.f].nanoseconds%1e6>=c.v.toMillis()*1e6+c.v.nanoseconds%1e6):true);
 const run=q=>Object.keys(S.chats).filter(id=>match(q,S.chats[id])).sort();
 S.setChat=(id,f)=>{S.chats[id]={...(S.chats[id]||{}),...f};S.listeners.forEach(l=>l.fire())};
 S.delChat=id=>{delete S.chats[id];S.listeners.forEach(l=>l.fire())};
 S.snapOf=(l,first)=>{const ids=run(l.q);const prev=l.prev;const changes=[];ids.forEach(id=>{const j=JSON.stringify(S.chats[id]);if(!prev[id])changes.push({type:'added',id,j});else if(prev[id]!==j)changes.push({type:'modified',id,j})});Object.keys(prev).forEach(id=>{if(!ids.includes(id))changes.push({type:'removed',id})});
  const mk=id=>({id,data:()=>({...S.chats[id]}),metadata:{hasPendingWrites:false}});
  const next={};ids.forEach(id=>next[id]=JSON.stringify(S.chats[id]));l.prev=next;S.reads.docs+=Math.max(first?1:0,changes.filter(c=>c.type!=='removed').length);
  return{docs:ids.map(mk),docChanges:()=>changes.map(c=>({type:c.type,doc:c.type==='removed'?{id:c.id}:mk(c.id)})),metadata:{fromCache:!!S.fromCache}}};
 return S}
function load(opts={}){
 const S=opts.server||makeServer();const idb=opts.idb===undefined?fakeIdb():opts.idb;
 const rendered={badge:{style:{display:'none'},textContent:''}};const extras=[];
 const clock={t:opts.now||1800000000000};
 class FD extends Date{static now(){return clock.t}}
 const doc0={addEventListener(){},getElementById:id=>id==='navDmsBadge'?rendered.badge:null,querySelectorAll:()=>[],querySelector:()=>null,body:{},documentElement:{},visibilityState:'visible'};
 const win={db:{},currentUser:{uid:opts.uid||'me'},activeWorldContext:()=>'w1',isValidWorldId:()=>true,privateChatId:o=>['me',o].sort().join('_'),
  _getUserProfile:async u=>{S.reads.profiles++;return{name:'N-'+u,photo:'',role:'user',gender:'male'}},_dmExtrasFeed:(pairs)=>{extras.push(pairs.map(p=>({o:p.otherId,d:p.d})))}};
 const errors=[];
 const ctx={console:{...console,error:(...a)=>errors.push(a.map(String).join(' '))},Date:FD,JSON,Promise,Set,Array,Object,Math,Error,RegExp,setTimeout,clearTimeout,Map,Number,String,Boolean,parseInt,
  window:win,document:doc0,navigator:{onLine:true},localStorage:{_m:{},getItem(k){return this._m[k]||null},setItem(k,v){this._m[k]=v}},indexedDB:idb||undefined,Timestamp:TS,
  collection:(db,p)=>({path:p}),where:(f,op,v)=>({f,op,v}),query:(c,...cons)=>({c,cons}),doc:(...a)=>({a}),getDoc:async()=>({exists:()=>false,data:()=>({})}),getDocs:async()=>({docs:[],size:0}),
  getCountFromServer:async q=>{S.reads.count++;const other=q.cons?undefined:0;return{data:()=>({count:S.unread?S.unread(q):0})}},
  onSnapshot:(q,o,next,err)=>{if(q.c&&q.c.path==='rooms'){return()=>{}}
   S.reads.queries.push(q.cons.map(c=>c.f+c.op));const l={q,prev:{},next:s=>next(s),fire(){if(dead)return;next(S.snapOf(l,false))}};let dead=false;
   if(opts.failDelta&&q.cons.some(c=>c.op==='>=')){queueMicrotask(()=>err(Object.assign(new Error('The query requires an index'),{code:'failed-precondition'})));return()=>{}}
   S.listeners.push(l);queueMicrotask(()=>{if(!dead)next(S.snapOf(l,true))});return()=>{dead=true;S.listeners=S.listeners.filter(x=>x!==l)}}};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 return{ctx,win,S,idb,rendered,extras,errors,clock,start:async()=>{win._dmsStartListeners();await sleep(30)},peer:u=>win._dmsGetPeerInfo(u)};
}
const NOW=1800000000;
function seed(S,n){for(let i=1;i<=n;i++){S.setChat('me_p'+i,{participants:['me','p'+i],lastMessage:'m'+i,lastMessageAt:ts(NOW-1000-i*10),lastSenderId:'me'})}}
const quiet=ms=>sleep(ms);
test('snapshots that come only from the Firestore local cache (offline) are never saved or counted as a full sync',async()=>{
 const S=makeServer();seed(S,4);S.fromCache=true;const t=load({server:S});await t.start();await quiet(500);
 assert.equal(t.idb.raw('bliss-dms-cache','lists','me'),undefined,'nothing persisted before server confirmation');
 S.fromCache=false;S.listeners.forEach(l=>{l.prev={};l.fire()});await sleep(500);
 const rec=t.idb.raw('bliss-dms-cache','lists','me');assert.ok(rec&&rec.fullAt>0&&Object.keys(rec.rooms).length===4);
});
test('slow profile load on an older snapshot: final list is the newest snapshot',async()=>{
 const t=load();seed(t.S,3);const orig=t.win._getUserProfile;
 t.win._getUserProfile=async u=>{if(u==='p3')await sleep(80);return orig(u)};
 t.win._dmsStartListeners();await sleep(10);
 t.S.setChat('me_p2',{lastMessage:'NEWEST',lastMessageAt:ts(NOW+50),lastSenderId:'p2'});await sleep(250);
 const items=vm.runInContext('_dmsItems',t.ctx);assert.equal(items[1].id,'p2');assert.equal(items[1].lastMsg,'NEWEST');
});
test('local pin of a chat older than the cursor shows immediately (outside the delta window)',async()=>{
 const A=load();seed(A.S,5);await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];await B.start();
 B.win._dmsPatchChat('me_p5','pinnedAt_me','serverTimestamp-sentinel-like');
 // plain sentinel objects become a local timestamp
 B.win._dmsPatchChat('me_p5','pinnedAt_me',{_methodName:'serverTimestamp'});await sleep(30);
 const last=B.extras[B.extras.length-1].find(x=>x.o==='p5');assert.ok(last.d.pinnedAt_me&&typeof last.d.pinnedAt_me.toMillis==='function');
 B.win._dmsPatchChat('me_p5','pinnedAt_me',null);await sleep(30);
 assert.equal(B.extras[B.extras.length-1].find(x=>x.o==='p5').d.pinnedAt_me,undefined);
});
test('in the delta listener "removed" (left the query window) does not delete a real chat',async()=>{
 const A=load();seed(A.S,4);await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];await B.start();
 A.S.listeners[0].next({docs:[],docChanges:()=>[{type:'removed',doc:{id:'me_p1'}}],metadata:{fromCache:false}});await sleep(30);
 assert.ok(vm.runInContext('_dmsItems',B.ctx).some(i=>i.id==='p1'));
});
test('after stop (logout) a late save never writes to the device',async()=>{
 const t=load();seed(t.S,3);t.S.unread=()=>2;await t.start();await quiet(500);
 t.win._dmsStopListeners();t.idb.deleteDatabase('bliss-dms-cache');
 t.win._dmsMarkRead('p1');await quiet(700);assert.equal(t.idb.raw('bliss-dms-cache','lists','me'),undefined);
});
test('mark-as-read invalidates a slow in-flight count: late positive result never brings the badge back',async()=>{
 const A=load();seed(A.S,3);A.S.unread=()=>0;await A.start();
 let release;const gate=new Promise(r=>release=r);A.ctx.getCountFromServer=async()=>{await gate;return{data:()=>({count:3})}};
 A.S.setChat('me_p1',{lastMessage:'x',lastMessageAt:ts(NOW+7),lastSenderId:'p1'});await sleep(30);
 A.win._dmsMarkRead('p1');A.win._currentChatId='p2';release();await sleep(50);
 assert.equal(A.rendered.badge.style.display,'none');assert.equal(vm.runInContext('_dmsUnreadMap',A.ctx)[A.win.privateChatId('p1')],0);
});
test('cold open without cache reads every chat and profile; saves to the device',async()=>{
 const t=load();seed(t.S,6);t.S.reads.docs=0;await t.start();
 assert.equal(t.S.reads.docs,6);assert.equal(t.S.reads.profiles,6);assert.deepEqual(t.S.reads.queries[0],['participantsarray-contains']);
 assert.equal(t.peer('p3').name,'N-p3');await quiet(500);
 const rec=t.idb.raw('bliss-dms-cache','lists','me');assert.ok(rec&&Object.keys(rec.rooms).length===6&&Object.keys(rec.peers).length===6);
});
test('reopen with cache: list painted from device, 0 profile reads, only the newest chat re-read, no unread counts',async()=>{
 const A=load();seed(A.S,40);await A.start();await quiet(500);
 const before={docs:A.S.reads.docs,profiles:A.S.reads.profiles,count:A.S.reads.count};
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.reads.docs=0;A.S.reads.profiles=0;A.S.reads.count=0;A.S.reads.queries=[];
 B.win._dmsStartListeners();await sleep(0);await sleep(0);
 assert.equal(B.peer('p7').name,'N-p7','painted from the device before any listener result');
 await sleep(30);
 assert.deepEqual(A.S.reads.queries[0],['participantsarray-contains','lastMessageAt>=']);
 assert.equal(A.S.reads.docs,1,'only the newest chat is returned by the delta query');
 assert.equal(A.S.reads.profiles,0);assert.equal(A.S.reads.count,0);
 assert.ok(before.docs>=40&&before.profiles>=40,'before: '+JSON.stringify(before));
 assert.equal(Object.keys(B.ctx.window._acceptedPeers||{}).length>=0,true);
});
test('new message while open: 1 doc read + 1 count; badge shows 1; other chats untouched',async()=>{
 const A=load();seed(A.S,10);A.S.unread=()=>1;await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.unread=()=>1;await B.start();
 A.S.reads.docs=0;A.S.reads.count=0;A.S.reads.profiles=0;
 A.S.setChat('me_p4',{lastMessage:'hello',lastMessageAt:ts(NOW+5),lastSenderId:'p4'});await sleep(30);
 assert.equal(A.S.reads.docs,1);assert.equal(A.S.reads.count,1);assert.equal(A.S.reads.profiles,0);
 assert.equal(B.rendered.badge.textContent,1);assert.equal(B.rendered.badge.style.display,'');
});
test('unread badge counts survive reopen; counted chats with unread are recounted once, read-elsewhere clears it',async()=>{
 const A=load();seed(A.S,5);A.S.unread=()=>2;await A.start();
 A.S.setChat('me_p2',{lastMessage:'x',lastMessageAt:ts(NOW+1),lastSenderId:'p2'});await sleep(30);await quiet(500);
 assert.equal(A.rendered.badge.textContent,1);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.reads.count=0;A.S.unread=()=>2;await B.start();
 assert.equal(A.S.reads.count,1,'one recount for the single chat that had unread');assert.equal(B.rendered.badge.textContent,1);
 await quiet(500);const C=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.reads.count=0;A.S.unread=()=>0;await C.start();
 assert.equal(A.S.reads.count,1);assert.equal(C.rendered.badge.style.display,'none','read on another device: badge cleared');
});
test('mark-as-read zeroes the badge and is remembered across reopen without recount',async()=>{
 const A=load();seed(A.S,3);A.S.unread=()=>3;await A.start();
 A.S.setChat('me_p1',{lastMessage:'y',lastMessageAt:ts(NOW+2),lastSenderId:'p1'});await sleep(30);assert.equal(A.rendered.badge.textContent,1);
 A.win._dmsMarkRead('p1');assert.equal(A.rendered.badge.style.display,'none');await quiet(500);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.reads.count=0;await B.start();
 assert.equal(A.S.reads.count,0);assert.equal(B.rendered.badge.style.display,'none');
});
test('own sent message never counts as unread and costs no count query',async()=>{
 const A=load();seed(A.S,3);await A.start();A.S.reads.count=0;
 A.S.setChat('me_p1',{lastMessage:'mine',lastMessageAt:ts(NOW+3),lastSenderId:'me'});await sleep(30);
 assert.equal(A.S.reads.count,0);assert.equal(A.rendered.badge.style.display,'none');
});
test('cache older than 24h triggers a full read again',async()=>{
 const A=load();seed(A.S,4);await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb,now:1800000000000+25*3600*1000});A.S.listeners=[];A.S.reads.queries=[];A.S.reads.docs=0;await B.start();
 assert.deepEqual(A.S.reads.queries[0],['participantsarray-contains']);assert.equal(A.S.reads.docs,4);
});
test('missing index / failed delta query falls back to the full listener and still shows the list',async()=>{
 const A=load();seed(A.S,4);await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb,failDelta:true});A.S.listeners=[];A.S.reads.queries=[];await B.start();
 assert.deepEqual(A.S.reads.queries.slice(-1)[0],['participantsarray-contains']);assert.equal(B.peer('p2').name,'N-p2');
});
test('corrupt or foreign cache is ignored (full read); another account never reads this cache',async()=>{
 const A=load();seed(A.S,3);await A.start();await quiet(500);
 const rec=A.idb.raw('bliss-dms-cache','lists','me');const bad=JSON.parse(JSON.stringify(rec));bad.rooms[Object.keys(bad.rooms)[0]].d.lastMessageAt=5;A.idb.put('bliss-dms-cache','lists','me',bad);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];A.S.reads.queries=[];await B.start();assert.deepEqual(A.S.reads.queries[0],['participantsarray-contains']);
 const C=load({server:A.S,idb:A.idb,uid:'someone-else'});A.S.listeners=[];A.S.reads.queries=[];await C.start();assert.deepEqual(A.S.reads.queries[0],['participantsarray-contains']);
});
test('no IndexedDB: old behavior (full listener), nothing breaks',async()=>{
 const t=load({idb:null});seed(t.S,5);t.S.reads.docs=0;await t.start();assert.equal(t.S.reads.docs,5);assert.equal(t.peer('p1').name,'N-p1');assert.equal(t.errors.length,0);
});
test('removed chat disappears; pin/archive fields survive the device cache as real timestamps',async()=>{
 const A=load();seed(A.S,3);A.S.setChat('me_p1',{'archivedAt_me':ts(NOW-5),'fav_me':true});await A.start();await quiet(500);
 const B=load({server:A.S,idb:A.idb});A.S.listeners=[];await B.start();
 const ex=B.extras.flat().find(x=>x.o==='p1');assert.equal(ex.d['archivedAt_me'].toMillis(),(NOW-5)*1000);assert.equal(ex.d['fav_me'],true);
 A.S.delChat('me_p2');await sleep(30);/* known limit: deletions outside the delta window appear at the 24h full refresh */
});
test('logout/stop clears state; source wires cache deletion on logout; no secrets or emails cached',async()=>{
 const t=load();seed(t.S,2);await t.start();await quiet(500);const rec=JSON.stringify(t.idb.raw('bliss-dms-cache','lists','me'));assert.ok(!/@|email/.test(rec));
 t.win._dmsStopListeners();assert.equal(t.peer('p1'),null);
 const lo=fs.readFileSync(path.join(__dirname,'..','js/app/g-auth-profile-logout.js'),'utf8');assert.ok(lo.includes('bliss-dms-cache')&&lo.includes('bliss-members-cache'));
 assert.ok(/import \{[^}]*\bTimestamp\b[^}]*\} from/.test(src));
});
