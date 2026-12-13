const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'..','js/app/k-usercache-publicid.js'),'utf8');
const A=src.indexOf('const CACHE_TTL_MS ='),B=src.indexOf('window._searchWorldUsers = _searchWorldUsers;',A);
if(A<0||B<0)throw new Error('bounded directory block markers moved in k-usercache-publicid.js');
const code=src.slice(A,B)+'\n';
const DEFAULT_USERS=[
 {id:'owner',worldId:'__',name:'Owner',publicId:'111111'},
 {id:'u1',worldId:'w1',name:'محمد أحمد',publicId:'222222'},
 {id:'u2',worldId:'w1',name:'محمد علي',publicId:'333333'},
 {id:'u3',worldId:'w1',name:'سارة',publicId:'444444'}
];
function make(opts={}){
 const world={w:'w1'},calls=[];
 const users=(opts.users||DEFAULT_USERS).map(u=>({...u}));
 const ctx={console,JSON,Map,Set,Promise,Date,Math,Number,String,Object,RegExp,Error,
  window:{currentUser:{uid:'me'},activeWorldContext:()=>world.w,isOwner:()=>false},
  db:{},OWNER_UID:'owner',
  collection:(...x)=>({col:x}),doc:(...x)=>x[x.length-1],where:(...x)=>({where:x}),orderBy:(...x)=>({orderBy:x}),documentId:()=>'__name__',
  limit:n=>({limit:n}),startAt:v=>({startAt:v}),endAt:v=>({endAt:v}),startAfter:v=>({startAfter:v}),
  query:(...parts)=>{const q={parts};calls.push(q);return q},
  getDoc:async ref=>{const u=users.find(x=>x.id===ref);return{exists:()=>!!u,id:ref,data:()=>({...u})}},
  getDocs:async q=>{
   const parts=q.parts,lim=(parts.find(p=>p.limit)||{}).limit;
   const w=(parts.find(p=>p.where&&p.where[0]==='worldId')||{}).where?.[2];
   const idEq=(parts.find(p=>p.where&&p.where[0]==='publicId')||{}).where?.[2];
   const nameOrd=parts.some(p=>p.orderBy&&p.orderBy[0]==='name');
   const sAt=(parts.find(p=>p.startAt)||{}).startAt, eAt=(parts.find(p=>p.endAt)||{}).endAt;
   const after=(parts.find(p=>p.startAfter)||{}).startAfter;
   if(opts.indexMissing&&nameOrd)throw Object.assign(Error('The query requires an index.'),{code:'failed-precondition'});
   if(opts.publicIdIndexMissing&&idEq!==undefined)throw Object.assign(Error('The query requires an index.'),{code:'failed-precondition'});
   if(opts.offline)throw Object.assign(Error('unavailable'),{code:'unavailable'});
   if(opts.switchOn){ctx.window.currentUser={uid:'other'};}
   let list=users.filter(u=>w===undefined||u.worldId===w);
   if(idEq!==undefined)list=list.filter(u=>u.publicId===idEq);
   if(nameOrd)list.sort((x,y)=>x.name.localeCompare(y.name));
   else list.sort((x,y)=>(x.id<y.id?-1:x.id>y.id?1:0));
   if(sAt!==undefined)list=list.filter(u=>u.name>=sAt);
   if(eAt!==undefined)list=list.filter(u=>u.name<=eAt);
   if(after!==undefined){const i=list.findIndex(u=>u.id===after);list=i<0?[]:list.slice(i+1);}
   if(lim!==undefined)list=list.slice(0,lim);
   return{docs:list.map(u=>({id:u.id,data:()=>({...u})})),metadata:{fromCache:false}};
  }};
 vm.createContext(ctx);vm.runInContext(code,ctx);
 const queries=()=>calls;
 return{ctx,calls,queries,world,users};
}
const ids=l=>l.map(u=>u.id).sort();

test('@ search is one bounded prefix query, never a whole-world read',async()=>{
 const t=make();const list=await t.ctx._searchWorldUsers('محمد');
 assert.equal(t.calls.length,1);
 const parts=t.calls[0].parts;
 assert.equal((parts.find(p=>p.limit)||{}).limit,20);
 assert.deepEqual((parts.find(p=>p.orderBy)||{}).orderBy,['name']);
 assert.equal((parts.find(p=>p.startAt)||{}).startAt,'محمد');
 assert.equal((parts.find(p=>p.endAt)||{}).endAt,'محمد\uf8ff');
 assert.equal((parts.find(p=>p.where&&p.where[0]==='worldId')||{}).where[2],'w1');
 assert.equal(ids(list).join(','),'u1,u2');
});

test('empty query still asks for one bounded page (first 20 by name)',async()=>{
 const t=make();const list=await t.ctx._searchWorldUsers('');
 assert.equal(t.calls.length,1);
 assert.equal((t.calls[0].parts.find(p=>p.limit)||{}).limit,20);
 assert.equal(t.calls[0].parts.some(p=>p.startAt),false);
 assert.ok(ids(list).includes('u1'));
});

test('missing name index falls back to at most four bounded 30-row pages',async()=>{
 const t=make({indexMissing:true});const list=await t.ctx._searchWorldUsers('محمد');
 const scans=t.calls.filter(q=>q.parts.some(p=>p.limit));
 assert.equal((scans[0].parts.find(p=>p.limit)||{}).limit,20,'first attempt is the prefix query');
 assert.ok(scans.length<=5,'one prefix attempt plus at most four scans');
 for(const q of scans.slice(1))assert.equal((q.parts.find(p=>p.limit)||{}).limit,30);
 assert.equal(ids(list).join(','),'u1,u2');
});

test('a missing index is remembered for the session: one failed attempt total',async()=>{
 const t=make({indexMissing:true});
 await t.ctx._searchWorldUsers('محمد');
 await t.ctx._searchWorldUsers('سا');
 await t.ctx._searchWorldUsers('محمد علي');
 const prefix=t.calls.filter(q=>(q.parts.find(p=>p.limit)||{}).limit===20&&q.parts.some(p=>p.orderBy));
 assert.equal(prefix.length,1);
});

test('a numeric publicId finds the exact member the name prefix cannot',async()=>{
 const t=make();const list=await t.ctx._searchWorldUsers('444444');
 assert.ok(ids(list).includes('u3'));
 const byId=t.calls.filter(q=>q.parts.some(p=>p.where&&p.where[0]==='publicId'));
 assert.equal(byId.length,1);
 assert.ok((byId[0].parts.find(p=>p.limit)||{}).limit<=20);
});

test('a missing publicId index does not throw and does not broaden the read',async()=>{
 const t=make({publicIdIndexMissing:true});
 const list=await t.ctx._searchWorldUsers('444444');
 assert.equal(ids(list).join(','),'');
 for(const q of t.calls)assert.ok((q.parts.find(p=>p.limit)||{}).limit<=20);
});

test('a switched account during a search rejects instead of publishing',async()=>{
 const t=make({switchOn:true});
 await assert.rejects(t.ctx._searchWorldUsers('محمد'),/context changed/);
});

test('non-index failures reject and are never widened into a scan',async()=>{
 const t=make({offline:true});
 await assert.rejects(t.ctx._searchWorldUsers('محمد'),/unavailable/);
 assert.equal(t.calls.length,1);
});

test('the same search is answered from memory: one query for repeats',async()=>{
 const t=make();
 await t.ctx._searchWorldUsers('محمد');
 await t.ctx._searchWorldUsers('محمد');
 await t.ctx._searchWorldUsers('  محمد  ');
 assert.equal(t.calls.length,1);
});

test('the memory cache is dropped when the world or account changes',async()=>{
 const t=make();
 await t.ctx._searchWorldUsers('محمد');
 t.world.w='w2';
 await t.ctx._searchWorldUsers('محمد');
 assert.equal(t.calls.length,2);
 t.world.w='w1';t.ctx.window.currentUser={uid:'other'};
 await t.ctx._searchWorldUsers('محمد');
 assert.equal(t.calls.length,3);
});

test('the owner (outside the world scope) joins only when it matches, at one doc read',async()=>{
 const t=make();const hit=await t.ctx._searchWorldUsers('Ow');
 assert.ok(ids(hit).includes('owner'));
 const miss=await t.ctx._searchWorldUsers('محمد');
 assert.ok(!ids(miss).includes('owner'));
});

test('the row limit is clamped to 50 no matter what a caller asks',async()=>{
 const t=make();await t.ctx._searchWorldUsers('محمد',{limit:999});
 assert.equal((t.calls[0].parts.find(p=>p.limit)||{}).limit,50);
});

test('no whole-world reader is left in the module',()=>{
 for(const gone of ['_getWorldUsers','_mFullRead','_loadMembers','_mFullRead','getCountFromServer'])assert.ok(!src.includes(gone),gone+' must not exist');
 assert.ok(!/getDocs\(\s*collection\(db,\s*"users"\s*\)/.test(src));
});

test('every Firestore function the directory calls is imported at the top of the module',()=>{
 const imp=/import \{([^}]*)\} from "https:\/\/www\.gstatic\.com\/firebasejs\/10\.12\.0\/firebase-firestore\.js"/.exec(src)[1].split(',').map(x=>x.trim());
 for(const n of ['collection','doc','documentId','endAt','getDoc','getDocs','limit','orderBy','query','startAfter','startAt','updateDoc','where'])assert.ok(imp.includes(n),n);
});
