/* Guard: الإخطارات السريعة — صفر getDoc لكل إخطار، استعلام واحد لكل دفعة،
   كاش الإخفاء على الجهاز لكل مستخدم، وتخطي أي إخطار اتفحص في الجلسة. */
const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const raw=fs.readFileSync(path.join(__dirname,'../js/quick-notifications.js'),'utf8');
const source=raw.replace(/import\s*\{[\s\S]*?\}\s*from\s*"[^"]+";/,'');
const flush=async()=>{for(let i=0;i<4;i++)await new Promise(r=>setImmediate(r));};

function makeStorage(seed){const m=new Map(Object.entries(seed||{}));return{getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),_map:m};}

function setup(opts){
  opts=opts||{};
  const storage=makeStorage(opts.storage);
  const calls={getDocs:[],setDoc:[],addDoc:[]};
  const stateDocs=opts.stateDocs||[];          // [{id,data:{dismissed:true}}]
  const els={};const el=id=>els[id]||(els[id]={id,textContent:'',innerHTML:'',classList:{add(){},remove(){}},appendChild(){}});
  const document={getElementById:id=>el(id),createElement:()=>({classList:{add(){}},appendChild(){},style:{}}),body:{appendChild(){}}};
  const listeners=[];const timers=[];const pending=[];
  const sdk={
    collection:(db,...p)=>({col:p}),
    query:(...a)=>a,
    where:(...a)=>({where:a}),
    orderBy:(...a)=>({order:a}),
    limit:n=>({limit:n}),
    documentId:()=>'__name__',
    onSnapshot:(q,cb)=>{listeners.push({q,cb});return()=>{};},
    doc:(db,...p)=>({path:p}),
    getDocs:async q=>{
      calls.getDocs.push(q);
      if(opts.failGetDocs)throw Error('offline');
      if(opts.deferGetDocs)return new Promise(res=>{pending.push(()=>res({docs:[]}));});
      const w=q.find(x=>x&&x.where&&x.where[0]==='__name__');
      const ids=w?w.where[2]:[];
      return {docs:stateDocs.filter(d=>ids.includes(d.id)).map(d=>({id:d.id,data:()=>d.data}))};
    },
    setDoc:async(ref,data)=>{calls.setDoc.push({ref,data});},
    addDoc:async()=>{calls.addDoc.push(1);},
    serverTimestamp:()=>({__ts:true})
  };
  const window={
    db:{}, localStorage:storage,
    currentUser:{uid:opts.uid||'u1',metadata:{creationTime:'2026-01-01T00:00:00Z'}},
    currentUserWorldId:()=> 'is_1',
    _currentUserData:{createdAt:{toMillis:()=>Date.parse('2026-01-01T00:00:00Z')}},
    _appConfirm:async()=>true
  };
  const ctx={...sdk,window,document,console:{error(){},log(){}},setTimeout:fn=>{timers.push(fn);return timers.length;},requestAnimationFrame:fn=>fn(),Promise,JSON,Object,Array,String,Date,Math};
  ctx.window.window=window;
  vm.createContext(ctx);
  vm.runInContext(source,ctx);
  function runTimers(){while(timers.length){const fn=timers.shift();fn();}}
  function fire(index,ids){
    const cb=listeners[index].cb;
    cb({docChanges:()=>ids.map(id=>({type:'added',doc:{id,data:()=>({title:'إخطار '+id,body:'نص',active:true,createdAt:{toMillis:()=>Date.parse('2026-02-01T00:00:00Z')}})}}))});
  }
  function showTitles(){
    const seen=[];runTimers();
    for(let i=0;i<40;i++){const t=els['qnTitle'];if(t&&t.textContent&&seen[seen.length-1]!==t.textContent)seen.push(t.textContent);runTimers();if(seen.length>=40)break;}
    return seen;
  }
  const resolveAll=()=>{while(pending.length)pending.shift()();};
  return {window,ctx,storage,calls,listeners,fire,runTimers,el,showTitles,resolveAll};
}

const ids=n=>Array.from({length:n},(_,i)=>'n'+i);

test('20 إخطار في snapshot واحد = استعلام واحد فقط، وصفر getDoc',async()=>{
  const x=setup();
  assert.doesNotMatch(source,/\bgetDoc\s*\(/,'مافيش getDoc خالص في الملف');
  x.window.qnStartListening();
  x.fire(0,ids(10));x.fire(1,ids(10).map(i=>'w'+i));
  await flush();
  assert.equal(x.calls.getDocs.length,1,'استعلام واحد لكل snapshot');
  const w=x.calls.getDocs[0].find(y=>y&&y.where);
  assert.equal(w.where[0],'__name__');
  assert.equal(w.where[1],'in');
  assert.equal(w.where[2].length,20,'كل الـ20 id في نفس الاستعلام');
  assert.equal(x.calls.getDocs[0].find(y=>y&&y.limit),undefined,'مافيش limit — استعلام ids واحد');
});

test('تعديل نفس الإخطارات مرة تانية = صفر قراءة زيادة في نفس الجلسة',async()=>{
  const x=setup();
  x.window.qnStartListening();
  x.fire(0,ids(10));x.fire(1,ids(10).map(i=>'w'+i));await flush();
  assert.equal(x.calls.getDocs.length,1);
  x.fire(0,ids(10));x.fire(1,ids(10).map(i=>'w'+i));await flush();
  assert.equal(x.calls.getDocs.length,1,'modified ما بيعملش قراءة تانية');
});

test('المخفي المحفوظ على الجهاز ما بيتسألش عنه أصلًا',async()=>{
  const hidden={qnHidden:'u1'};const store={'qnHidden:u1':JSON.stringify(['n0','n1','n2','n3','n4'])};
  const x=setup({storage:store});
  x.window.qnStartListening();
  x.fire(0,ids(10));await flush();
  const w=x.calls.getDocs[0].find(y=>y&&y.where);
  assert.equal(w.where[2].length,5,'بنسأل بس عن الـ5 اللي مش معروفين');
  assert.deepEqual(Array.from(w.where[2]).sort(),['n5','n6','n7','n8','n9']);
});

test('مستندات الحالة الراجعة بتتحفظ محليًا وبتتمنع من العرض، والفتح اللي بعده بصفر استعلام',async()=>{
  const x=setup({stateDocs:[{id:'n0',data:{dismissed:true}},{id:'n1',data:{dismissed:true}},{id:'n2',data:{dismissed:true}}]});
  x.window.qnStartListening();
  x.fire(0,ids(3));await flush();
  assert.equal(x.calls.getDocs.length,1,'أول فتح: استعلام واحد');
  const saved=JSON.parse(x.storage.getItem('qnHidden:u1'));
  assert.deepEqual(saved.sort(),['n0','n1','n2']);
  assert.deepEqual(x.showTitles(),[],'التلاتة مخفيين → مااتعرضش حاجة');

  const y=setup({storage:{'qnHidden:u1':x.storage.getItem('qnHidden:u1')}});
  y.window.qnStartListening();
  y.fire(0,ids(3));await flush();
  assert.equal(y.calls.getDocs.length,0,'كلهم معروفين على الجهاز → صفر استعلام');
  assert.deepEqual(y.showTitles(),[]);
});

test('تبديل الحساب على نفس الجهاز ما بيورثش مخفيات غيره',async()=>{
  const store={'qnHidden:u1':JSON.stringify(['n0','n1'])};
  const x=setup({storage:store,uid:'u2'});
  x.window.qnStartListening();
  x.fire(0,ids(2));await flush();
  const w=x.calls.getDocs[0].find(y=>y&&y.where);
  assert.deepEqual(Array.from(w.where[2]),['n0','n1'],'u2 بيسأل عن الإتنين لأن مخفيات u1 مش بتاعته');
  assert.equal(x.showTitles()[0],'إخطار n0','مخفيات u1 مااتورثتش — u2 بيشوف إخطاراته');
});

test('«ذكرني» ما بيكتبش حاجة ويرجع يظهر في الجلسة اللي بعدها، و«إخفاء» بيتحفظ',async()=>{
  const x=setup();
  x.window.qnStartListening();
  x.fire(0,['n0']);await flush();
  x.el('qnRemindBtn').onclick();      // ذكرني
  await flush();
  assert.equal(x.calls.setDoc.length,0,'ذكرني = صفر كتابة');
  assert.equal(x.storage.getItem('qnHidden:u1'),null,'ذكرني مش بيتحفظ');

  const y=setup();
  y.window.qnStartListening();
  y.fire(0,['n0']);await flush();
  assert.deepEqual(y.showTitles(),['إخطار n0'],'بيظهر تاني في الجلسة الجديدة');

  y.el('qnDismissBtn').onclick();     // إخفاء
  await flush();
  assert.equal(y.calls.setDoc.length,1);
  assert.equal(y.calls.setDoc[0].data.dismissed,true);
  assert.deepEqual(JSON.parse(y.storage.getItem('qnHidden:u1')),['n0']);

  const z=setup({storage:{'qnHidden:u1':y.storage.getItem('qnHidden:u1')}});
  z.window.qnStartListening();
  z.fire(0,['n0']);await flush();
  assert.equal(z.calls.getDocs.length,0,'المخفي معروف → صفر قراءة');
  assert.deepEqual(z.showTitles(),[],'مااتعرضش تاني');
});

test('أكتر من 30 id بيتقسموا لدفعات من 30',async()=>{
  const x=setup();
  x.window.qnStartListening();
  const many=Array.from({length:35},(_,i)=>'m'+i);
  x.fire(0,many);await flush();
  assert.equal(x.calls.getDocs.length,2);
  assert.equal(x.calls.getDocs[0].find(y=>y&&y.where).where[2].length,30);
  assert.equal(x.calls.getDocs[1].find(y=>y&&y.where).where[2].length,5);
});

test('فشل الاستعلام بيعرض بدل ما يخفي، وما بيكررش القراءة مع كل تعديل',async()=>{
  const y=setup({failGetDocs:true});
  y.window.qnStartListening();
  y.fire(0,['n0']);await flush();
  assert.equal(y.calls.getDocs.length,1);
  assert.deepEqual(y.showTitles(),['إخطار n0'],'عند الشك نعرض بدل ما نخفي');
  y.fire(0,['n0']);await flush();
  assert.equal(y.calls.getDocs.length,1,'ما بيسألش تاني عن نفس الإخطار في الجلسة');
});

test('snapshot تاني بنفس المعرفات أثناء استعلام شغال ما بيعملش استعلام تاني',async()=>{
  const x=setup({deferGetDocs:true});
  x.window.qnStartListening();
  x.fire(0,ids(5));
  await flush();
  assert.equal(x.calls.getDocs.length,1,'الاستعلام الأول شغال');
  x.fire(0,ids(5));
  await flush();
  assert.equal(x.calls.getDocs.length,1,'نفس المعرفات وهي in-flight ما طلبتش استعلام تاني');
  x.resolveAll();await flush();
  x.fire(0,ids(5));
  await flush();
  assert.equal(x.calls.getDocs.length,1,'وبعد ما خلص، اتفحصت في الجلسة → صفر استعلام');
});

/* ── المستمعون المحدودون زمنيًا: مفيش جديد = صفر قراءة ── */
const createdAtWhere = q => q.find(y => y && y.where && y.where[0] === 'createdAt');

test('أول فتح: الحد الأدنى = تاريخ إنشاء الحساب (نفس دلالة الفلتر القديم)', async () => {
  const x = setup();
  x.window.qnStartListening();
  x.runTimers();
  const created = Date.parse('2026-01-01T00:00:00Z');
  for (const l of x.listeners) {
    const w = createdAtWhere(l.q);
    assert.ok(w, 'كل مستمع لازم يكون مقيّد بـ createdAt');
    assert.equal(w.where[1], '>');
    assert.equal(w.where[2].getTime(), created);
  }
  assert.equal(x.listeners.length, 2, 'مستمع العالم + المستمع العام');
});

test('بعد ما إخطار يتعرض، آخر قراءة بتتحفظ والفتح اللي بعده بصفر مستندات', async () => {
  const x = setup();
  x.window.qnStartListening();
  x.runTimers();
  x.fire(1, ['n0']);                 // مستمع العالم
  await flush();
  const shown = x.showTitles();
  assert.deepEqual(shown, ['إخطار n0']);
  const saved = Number(x.storage.getItem('qnSeen:u1:world:is_1'));
  assert.equal(saved, Date.parse('2026-02-01T00:00:00Z'), 'آخر قراءة = createdAt بتاع الإخطار');

  // الجلسة اللي بعدها على نفس الجهاز: الاستعلام يبدأ من آخر قراءة، والسيرفر
  // بيرجّع صفر مستندات (مفيش جديد) → صفر عرض وصفر استعلام حالة.
  const y = setup({ storage: { 'qnSeen:u1:world:is_1': String(saved) } });
  y.window.qnStartListening();
  y.runTimers();
  const w = createdAtWhere(y.listeners[1].q);
  assert.equal(w.where[2].getTime(), saved, 'الاستعلام بيبدأ من آخر قراءة على الجهاز');
  y.fire(1, []);            // snapshot فاضي = مفيش جديد
  await flush();
  assert.equal(y.calls.getDocs.length, 0, 'صفر قراءة حالة');
  assert.deepEqual(y.showTitles(), [], 'مفيش إعادة عرض');
});

test('إخطار جديد بعد آخر قراءة بيتعرض مرة واحدة ويحدّث آخر قراءة', async () => {
  const seen = Date.parse('2026-02-01T00:00:00Z');
  const x = setup({ storage: { 'qnSeen:u1:world:is_1': String(seen) } });
  x.window.qnStartListening();
  x.runTimers();
  x.listeners[1].cb({ docChanges: () => [{ type: 'added', doc: { id: 'n9', data: () => ({ title: 'جديد', body: 'نص', active: true, createdAt: { toMillis: () => Date.parse('2026-03-01T00:00:00Z') } }) } }] });
  await flush();
  assert.deepEqual(x.showTitles(), ['جديد']);
  assert.equal(Number(x.storage.getItem('qnSeen:u1:world:is_1')), Date.parse('2026-03-01T00:00:00Z'));
});

test('«ذكرني» بيتحفظ على الجهاز ويعود في الفتح الجاي بصفر قراءة', async () => {
  const x = setup();
  x.window.qnStartListening();
  x.fire(0, ['n0']);
  await flush();
  x.el('qnRemindBtn').onclick();       // ذكرني
  await flush();
  const saved = JSON.parse(x.storage.getItem('qnRemind:u1'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, 'n0');
  assert.equal(saved[0].title, 'إخطار n0');

  // جهاز/فتح جديد: مفيش أي snapshot ولا استعلام، وبرضه بيظهر
  const y = setup({ storage: { 'qnRemind:u1': x.storage.getItem('qnRemind:u1') } });
  y.window.qnStartListening();
  await flush();
  assert.deepEqual(y.showTitles(), ['إخطار n0'], 'بيظهر من الجهاز');
  assert.equal(y.calls.getDocs.length, 0, 'صفر قراءة');
});

test('«إخفاء» بيمسح «ذكرني» المحفوظ فما يرجعش تاني', async () => {
  const y = setup({ storage: { 'qnRemind:u1': JSON.stringify([{ id: 'n0', title: 'إخطار n0', body: '', createdAtMs: 1 }]) } });
  y.window.qnStartListening();
  await flush();
  assert.deepEqual(y.showTitles(), ['إخطار n0']);
  y.el('qnDismissBtn').onclick();
  await flush();
  assert.deepEqual(JSON.parse(y.storage.getItem('qnRemind:u1')), [], 'اتشال من قائمة «ذكرني»');
  assert.deepEqual(JSON.parse(y.storage.getItem('qnHidden:u1')), ['n0']);

  const z = setup({ storage: { 'qnRemind:u1': '[]', 'qnHidden:u1': '["n0"]' } });
  z.window.qnStartListening();
  await flush();
  assert.deepEqual(z.showTitles(), [], 'مايرجعش لا من الجهاز ولا من السيرفر');
});

test('«ذكرني» المتكرر ما بيتكررش في القائمة، والقيمة المستقبلية البعيدة بتتجاهل', async () => {
  const x = setup();
  x.window.qnStartListening();
  x.fire(0, ['n0']);
  await flush();
  x.el('qnRemindBtn').onclick();
  x.fire(0, ['n0']);
  await flush();
  assert.equal(JSON.parse(x.storage.getItem('qnRemind:u1')).length, 1, 'معرّف واحد = سطر واحد');

  const far = Date.now() + 400 * 24 * 3600 * 1000;
  const y = setup({ storage: { 'qnSeen:u1:world:is_1': String(far) } });
  y.window.qnStartListening();
  y.runTimers();
  const w = createdAtWhere(y.listeners[1].q);
  assert.equal(w.where[2].getTime(), Date.parse('2026-01-01T00:00:00Z'), 'قيمة مستقبلية بعيدة = ساعة بايظة → تاريخ الحساب');
});

test('إشعار اتعرَض ومااتقفلش ولا اتحذفش: يعود في الفتح الجاي بصفر قراءة', async () => {
  const x = setup();
  x.window.qnStartListening();
  x.fire(0, ['n0']);
  await flush();
  assert.deepEqual(x.showTitles(), ['إخطار n0']);
  // من غير أي ضغط: الإشعار بيتخزن وقت الوصول
  const saved = JSON.parse(x.storage.getItem('qnRemind:u1'));
  assert.equal(saved.length, 1, 'اتخزن وقت الوصول مش وقت الإغلاق');

  const y = setup({ storage: { 'qnRemind:u1': x.storage.getItem('qnRemind:u1') } });
  y.window.qnStartListening();
  await flush();
  assert.deepEqual(y.showTitles(), ['إخطار n0'], 'بيظهر تاني من الجهاز');
  assert.equal(y.calls.getDocs.length, 0, 'صفر قراءة');
});
