const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeFakeIDB}=require('./_fake-idb.cjs');
const path=require('path');
const cachePath=path.join(__dirname,'../js/chat-cache.js');
const doc=(id,ts,data={})=>({id:String(id),data:()=>({createdAt:{toMillis:()=>ts},uid:'u',text:'m'+id,...data})});
const open=async idb=>(await (await import(cachePath)).openChatCache(idb));
const flush=()=>new Promise(r=>setTimeout(r,0));

test('serialization round-trips timestamps, nested fields and plain data',async()=>{
  const {makeCachedDoc}=await import(cachePath);
  const d=makeCachedDoc('x',{createdAt:{__ts:123},text:'hi',poll:{endsAt:{__ts:9},votes:['a']},edited:true});
  const out=d.data();
  assert.equal(out.createdAt.toMillis(),123);
  assert.equal(out.createdAt.toDate().getTime(),123);
  assert.equal(out.poll.endsAt.toMillis(),9);
  assert.deepEqual(out.poll.votes,['a']);
  assert.equal(out.text,'hi');
  assert.equal(out.edited,true);
});

test('tail returns newest n in ascending time, ties broken by id',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w',[doc('b',5),doc('a',5),doc('c',7),doc('d',3)]);await flush();
  const tail=await cache.loadTail('me','w',3);
  assert.deepEqual(tail.map(x=>x.id),['a','b','c'],'ids order ties within the same timestamp');
  assert.equal(tail.at(-1).data().createdAt.toMillis(),7);
});

test('loadOlder skips the cursor message and same-timestamp newer ties',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w',[doc('a',5),doc('b',5),doc('c',5),doc('z',1)]);await flush();
  const older=await cache.loadOlder('me','w',5,5000000,'b',10);
  assert.deepEqual(older.map(x=>x.id),['z','a'],'only strictly older than (ts=5, nano=5e6, id=b)');
  const none=await cache.loadOlder('me','w',1,1000000,'z',10);
  assert.equal(none.length,0);
});

test('timestamps keep full precision: same millisecond ordered by nanoseconds then id',async()=>{
  const cache=await open(makeFakeIDB());
  const ts=(sec,nano)=>({seconds:sec,nanoseconds:nano,
    toMillis:()=>sec*1000+nano/1e6}); // كسرّي كفايربيز الحقيقي
  const d=(id,sec,nano)=>({id,data:()=>({createdAt:ts(sec,nano),uid:'u',text:'m'+id}),exists:()=>true});
  // كلها عند نفس المللي (5000): المللي وحده لا يرتّبها ولا يميّز مؤشراتها
  await cache.saveDocs('me','w',[d('b',5,300000),d('a',5,300000),d('c',5,900000),d('z',4,500000000)]);await flush();
  const tail=await cache.loadTail('me','w',10);
  assert.deepEqual(tail.map(x=>x.id),['z','a','b','c'],'Firestore order: nanos then id within one millisecond');
  const loaded=tail.at(-1).data().createdAt;
  assert.equal(loaded.seconds,5);assert.equal(loaded.nanoseconds,900000,'nanoseconds survive the round trip');
  assert.equal(Math.floor(loaded.toMillis()),5000,'rebuilt toMillis agrees with the stored ts field');
  // مؤشر بكامل الدقة: يتخطى b و c (نفس النانو ومعرّف >= b، أو نانو أكبر) ويُبقي z و a
  const older=await cache.loadOlder('me','w',5000,300000,'b',10);
  assert.deepEqual(older.map(x=>x.id),['z','a']);
  // مؤشر ناقص الدقة (من المللي) كان سيُبقي b و c — هذا ما يمنعه التخزين الكامل
  const afterC=await cache.loadOlder('me','w',5000,900000,'c',10);
  assert.deepEqual(afterC.map(x=>x.id),['z','a','b']);
});

test('fractional real-Firestore toMillis: close, reopen, and page older within one millisecond without loss',async()=>{
  const idb=makeFakeIDB();
  const ts=(sec,nano)=>({seconds:sec,nanoseconds:nano,toMillis:()=>sec*1000+nano/1e6}); // كسرّي
  const d=(id,sec,nano)=>({id,data:()=>({createdAt:ts(sec,nano),uid:'u',text:'m'+id}),exists:()=>true});
  let cache=await open(idb);
  // 5 رسائل بنفس المللي (5000 <= toMillis < 5001) بنانو مختلف — إلى e بأقل من ميكرو
  await cache.saveDocs('me','w',[d('a',5,100),d('b',5,200000),d('c',5,300000),d('d',5,400000),d('e',5,999999)]);await flush();
  cache=await open(idb); // إغلاق وإعادة فتح: كل ما يلي من بيانات مستعادة فقط
  const tail=await cache.loadTail('me','w',10);
  assert.deepEqual(tail.map(x=>x.id),['a','b','c','d','e']);
  const oldest=tail[0].data().createdAt;
  const none=await cache.loadOlder('me','w',Math.floor(oldest.toMillis()),oldest.nanoseconds,'a',10);
  assert.equal(none.length,0,'nothing older than the oldest');
  // أقدم آخر رسالتين (d) مؤشرًا: b و c لا تُفقدان رغم اشتراك الكل في المللي، والمؤشر لا يتكرر
  const tail2=await cache.loadTail('me','w',2);
  assert.deepEqual(tail2.map(x=>x.id),['d','e']);
  const oc=tail2[0].data().createdAt;
  const older=await cache.loadOlder('me','w',Math.floor(oc.toMillis()),oc.nanoseconds,'d',10);
  assert.deepEqual(older.map(x=>x.id),['a','b','c'],'no loss within one millisecond, cursor not repeated');
  // مؤشر عند e: كل الأربعة الأقدم
  const ec=tail2[1].data().createdAt;
  const older2=await cache.loadOlder('me','w',Math.floor(ec.toMillis()),ec.nanoseconds,'e',10);
  assert.deepEqual(older2.map(x=>x.id),['a','b','c','d']);
});

test('accounts and worlds never mix',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w1',[doc('m1',1)]);
  await cache.saveDocs('me','w2',[doc('m2',2)]);
  await cache.saveDocs('other','w1',[doc('m3',3)]);await flush();
  assert.deepEqual((await cache.loadTail('me','w1',10)).map(x=>x.id),['m1']);
  assert.deepEqual((await cache.loadTail('me','w2',10)).map(x=>x.id),['m2']);
  assert.deepEqual((await cache.loadTail('other','w1',10)).map(x=>x.id),['m3']);
});

test('pending messages (null createdAt) are never cached',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w',[doc('p',null),doc('q',4)]);await flush();
  assert.deepEqual((await cache.loadTail('me','w',10)).map(x=>x.id),['q']);
});

test('cap evicts the oldest and keeps the newest',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w',[doc('1',1),doc('2',2),doc('3',3),doc('4',4),doc('5',5)],3);await flush();
  assert.deepEqual((await cache.loadTail('me','w',10)).map(x=>x.id),['3','4','5']);
});

test('remove deletes exactly one cached message',async()=>{
  const cache=await open(makeFakeIDB());
  await cache.saveDocs('me','w',[doc('1',1),doc('2',2)]);await flush();
  await cache.remove('me','w','1');
  assert.deepEqual((await cache.loadTail('me','w',10)).map(x=>x.id),['2']);
});

test('unavailable IndexedDB falls back to null (no-cache path)',async()=>{
  const {openChatCache}=await import(cachePath);
  const broken={open:()=>{throw new Error('blocked');}};
  assert.equal(await openChatCache(broken),null);
});

test('large batch over the cap keeps exactly the newest 2000, isolated per account+world',async()=>{
  const cache=await open(makeFakeIDB());
  const big=Array.from({length:2050},(_,i)=>doc(String(i+1).padStart(4,'0'),i+1));
  await cache.saveDocs('me','w',big,2000);await flush();
  const mine=await cache.loadTail('me','w',3000);
  assert.equal(mine.length,2000,'exactly the cap survives');
  assert.equal(mine[0].id,'0051','the 50 oldest were evicted');
  assert.equal(mine.at(-1).id,'2050','newest kept');
  // العزل: حساب آخر وعالم آخر لا يمسهما الإخلاء
  await cache.saveDocs('other','w',Array.from({length:10},(_,i)=>doc('o'+i,i+1)));await flush();
  await cache.saveDocs('me','w2',Array.from({length:5},(_,i)=>doc('x'+i,i+1)));await flush();
  const big2=Array.from({length:2100},(_,i)=>doc(String(i+3000).padStart(4,'0'),i+3000));
  await cache.saveDocs('me','w',big2,2000);await flush();
  assert.equal((await cache.loadTail('other','w',100)).length,10,'other account intact');
  assert.equal((await cache.loadTail('me','w2',100)).length,5,'other world intact');
  assert.equal((await cache.loadTail('me','w',3000)).length,2000,'still exactly the cap');
});

test('read failure after open rejects (never resolves as an empty cache)',async()=>{
  const cache=await open(makeFakeIDB({fail:op=>op==='cursor'}));
  await assert.rejects(cache.loadTail('me','w',10),'loadTail rejects');
  await assert.rejects(cache.loadOlder('me','w',5,5000000,'x',10),'loadOlder rejects');
});

test('write failure rejects saveDocs so the caller can disable the cache',async()=>{
  const cache=await open(makeFakeIDB({fail:op=>op==='put'}));
  await assert.rejects(cache.saveDocs('me','w',[doc('1',1)]),'saveDocs rejects');
  const ok=await open(makeFakeIDB({fail:op=>op==='delete'}));
  await assert.rejects(ok.remove('me','w','1'),'remove rejects');
});
