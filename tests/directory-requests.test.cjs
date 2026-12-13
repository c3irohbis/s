const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'..','js/app/k-usercache-publicid.js'),'utf8');
const A=src.indexOf('const CACHE_TTL_MS ='),B=src.indexOf('window._searchWorldUsers = _searchWorldUsers;',A);
const code=src.slice(A,B)+'\n';
const USERS=[{id:'u1',worldId:'w1',name:'محمد أحمد',publicId:'222222'},{id:'u2',worldId:'w1',name:'سارة',publicId:'333333'}];
function make(opts={}){
 const calls=[];const world={w:'w1'};
 const ctx={console,JSON,Map,Set,Promise,Date,Math,Number,String,Object,RegExp,Error,
  window:{currentUser:{uid:'me'},activeWorldContext:()=>world.w,isOwner:()=>false},db:{},OWNER_UID:'owner',
  collection:(...x)=>({col:x}),doc:(...x)=>x[x.length-1],where:(...x)=>({where:x}),orderBy:(...x)=>({orderBy:x}),documentId:()=>'__name__',
  limit:n=>({limit:n}),startAt:v=>({startAt:v}),endAt:v=>({endAt:v}),startAfter:v=>({startAfter:v}),
  query:(...parts)=>{const q={parts};calls.push(q);return q},
  getDoc:async()=>({exists:()=>false,data:()=>({})}),
  getDocs:q=>{const parts=q.parts,lim=(parts.find(p=>p.limit)||{}).limit;
   const sAt=(parts.find(p=>p.startAt)||{}).startAt;
   const eAt=(parts.find(p=>p.endAt)||{}).endAt;
   let list=USERS.filter(u=>(!sAt||u.name>=sAt)&&(!eAt||u.name<=eAt));
   if(lim!==undefined)list=list.slice(0,lim);
   const out={docs:list.map(u=>({id:u.id,data:()=>({...u})})),metadata:{fromCache:false}};
   if(opts.hold)return new Promise(res=>opts.hold.push(()=>res(out)));
   if(opts.fail)return Promise.reject(Object.assign(Error('unavailable'),{code:'unavailable'}));
   return Promise.resolve(out);}};
 vm.createContext(ctx);vm.runInContext(code,ctx);return{ctx,calls,world};
}

test('two concurrent identical searches share one request',async()=>{
 const hold=[];const t=make({hold});
 const p1=t.ctx._searchWorldUsers('محمد'),p2=t.ctx._searchWorldUsers('محمد');
 await new Promise(r=>setTimeout(r,5));
 assert.equal(t.calls.length,1);
 hold.forEach(f=>f());
 const [a,b]=await Promise.all([p1,p2]);
 assert.equal(a,b);
 assert.equal(t.calls.length,1);
});

test('a failed request clears its pending entry so the retry runs again',async()=>{
 const t=make({fail:true});
 await assert.rejects(t.ctx._searchWorldUsers('محمد'),/unavailable/);
 assert.equal(t.calls.length,1);
 t.ctx.getDocs=async q=>{const parts=q.parts,lim=(parts.find(p=>p.limit)||{}).limit;let list=USERS.filter(u=>!((parts.find(p=>p.startAt)||{}).startAt)||u.name>=(parts.find(p=>p.startAt)||{}).startAt);if(lim!==undefined)list=list.slice(0,lim);return{docs:list.map(u=>({id:u.id,data:()=>({...u})})),metadata:{fromCache:false}}};
 const list=await t.ctx._searchWorldUsers('محمد');
 assert.equal(t.calls.length,2);
 assert.equal(list.map(u=>u.id).join(','),'u1');
});

test('concurrent searches for different text stay independent and bounded',async()=>{
 const hold=[];const t=make({hold});
 const p1=t.ctx._searchWorldUsers('محمد'),p2=t.ctx._searchWorldUsers('سارة');
 await new Promise(r=>setTimeout(r,5));
 assert.equal(t.calls.length,2);
 for(const q of t.calls)assert.ok((q.parts.find(p=>p.limit)||{}).limit<=20);
 hold.forEach(f=>f());
 const [a,b]=await Promise.all([p1,p2]);
 assert.equal(a.map(u=>u.id).join(','),'u1');
 assert.equal(b.map(u=>u.id).join(','),'u2');
});
