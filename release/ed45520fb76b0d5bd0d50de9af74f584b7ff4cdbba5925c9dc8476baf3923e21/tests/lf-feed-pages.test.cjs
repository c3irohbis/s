/* بحث «راحت فين» على المنشورات المحملة فقط: صفر قراءة زيادة، و«ابحث في الأقدم»
   بيحمّل الدفعة التالية بنفس المؤشر بدون قراءة أي منشور مرتين، ومفيش أي
   استعلام بلا limit في الملف. */
const {test}=require('node:test');const assert=require('node:assert/strict');const vm=require('node:vm');const fs=require('node:fs');const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../lost-found/js/lost-found-feed.js'),'utf8');
const flush=()=>new Promise(r=>setImmediate(r));

function setup(opts){
  opts=opts||{};
  const el={innerHTML:'',querySelector(){return null},querySelectorAll(){return[]},addEventListener(){}};
  const calls=[];let page=0;
  const records=Array.from({length:65},(_,i)=>({id:String(i),data:()=>({title:i===64?'محفظة في المكتبة':'مفقود',description:'وصف',status:'published'})}));
  const sdk={db:{},collection:(...x)=>x,where:(...x)=>({where:x}),orderBy:(...x)=>({order:x}),limit:n=>({limit:n}),startAfter:d=>({cursor:d.id}),query:(...x)=>x,
    getDocs:async q=>{calls.push(q);if(opts.fail)throw Error('offline');const start=page++*30;return{metadata:{fromCache:false},docs:records.slice(start,start+30)}},
    getCountFromServer:async()=>({data:()=>({count:0})})};
  const root=opts.rootTerm!==undefined?{querySelector:sel=>sel==='.lf-search'?{value:opts.rootTerm}:null}:undefined;
  const ctx={console,window:{currentUser:{uid:'me'},activeWorldContext:()=> 'a',toast:()=>{},
    __LF:{core:{state:root?{root}:{},registerUnsubscribe(){},getFS:async()=>sdk,escapeHtml:s=>s||'',getUserBadge:()=>'',formatRelativeTime:()=>''}}}};
  vm.createContext(ctx);
  vm.runInContext(source.replace('stop, render, onSearchInput,','stop, render, onSearchInput, loadNext, getState:()=>_ctx, getDocs:()=>_allDocs, getTerm:()=>_searchTerm, getMore:()=>_more, '),ctx);
  return {el,sdk,calls,ctx,view:ctx.window.__LF.feed};
}

test('البحث بيفلتر المحمّل بس، وصفر قراءة زيادة',async()=>{
  const x=setup();
  x.view.render(x.el);await flush();
  assert.equal(x.calls.length,1);
  assert.equal(x.view.getDocs().length,30);
  x.view.onSearchInput('محفظة');await flush();
  assert.equal(x.calls.length,1,'البحث ما عملش أي قراءة');
  assert.match(x.el.innerHTML,/مفيش نتائج في المنشورات المحملة/);
  assert.match(x.el.innerHTML,/ابحث في الأقدم/);
  assert.doesNotMatch(x.el.innerHTML,/البحث يشمل كل المنشورات/,'النص القديم اتشال');
  assert.match(x.el.innerHTML,/البحث في المنشورات المحملة فقط/);
});

test('«ابحث في الأقدم» بيكمّل بنفس المؤشر ويلاقي المنشور القديم، والزرار يختفي لما يخلص',async()=>{
  const x=setup();
  x.view.render(x.el);await flush();
  x.view.onSearchInput('محفظة');await flush();
  await x.view.loadNext(x.view.getState());
  assert.equal(x.calls.length,2);
  assert.equal(x.calls[1].at(-2).cursor,'29','الصفحة التانية كمّلت من مؤشر الصفحة الأولى');
  assert.doesNotMatch(x.el.innerHTML,/محفظة في المكتبة/);
  assert.match(x.el.innerHTML,/ابحث في الأقدم/,'لسه فيه أقدم');
  await x.view.loadNext(x.view.getState());
  assert.equal(x.calls.length,3);
  assert.equal(x.calls[2].at(-2).cursor,'59');
  assert.match(x.el.innerHTML,/محفظة في المكتبة/,'المنشور القديم ظهر بعد الضغط');
  assert.equal(x.view.getMore(),false);
  assert.doesNotMatch(x.el.innerHTML,/ابحث في الأقدم/,'الزرار اختفى لما المنشورات خلصت');
});

test('كل استعلام في الملف محدود بـ30 ومفيش مسار بيقرأ كل المنشورات',async()=>{
  assert.doesNotMatch(source,/loadSearch/,'loadSearch اتشالت');
  assert.doesNotMatch(source,/_searchDocs/,'_searchDocs اتشالت');
  const x=setup();
  x.view.render(x.el);await flush();
  await x.view.loadNext(x.view.getState());
  await x.view.loadNext(x.view.getState());
  for(const q of x.calls)assert.equal(q.at(-1).limit,30,'كل قراءة بحد 30');
  assert.equal(x.calls.length,3);
});

test('فشل الصفحة بيحافظ على المؤشر وما بيدّعيش إن مفيش نتائج',async()=>{
  const x=setup({fail:true});
  x.view.render(x.el);await flush();
  assert.equal(x.view.getDocs().length,0);
  assert.match(x.el.innerHTML,/ابحث في الأقدم|تحميل المزيد/,'الزرار باقي للمحاولة');
  assert.doesNotMatch(x.el.innerHTML,/مفيش نتائج مطابقة/);
  assert.equal(x.view.getMore(),true);
});

test('كلمة بحث قديمة ما بترجعش مع إعادة رسم الهيكل',async()=>{
  const x=setup({rootTerm:''});
  x.view.render(x.el);await flush();
  x.view.onSearchInput('قديم');await flush();
  assert.equal(x.view.getTerm(),'قديم');
  x.view.render(x.el);await flush();
  assert.equal(x.view.getTerm(),'','خانة البحث فاضية → مفيش فلتر قديم');
  assert.equal(x.view.getDocs().length,30);
});

test('حذف منشور محليًا بيشيله من نتائج البحث',async()=>{
  const x=setup();
  x.view.render(x.el);await flush();
  x.view.onSearchInput('مفقود');await flush();
  assert.match(x.el.innerHTML,/lf-post-card/);
  x.view.removeLocal('0','me');
  assert.equal(x.view.getDocs().some(p=>p.id==='0'),false);
});

test('«مفيش نتائج» بيعرض «ابحث في الأقدم» طول ما فيه صفحات لسه، والزرار بيختفي لما تخلص',async()=>{
  const x=setup();
  x.view.render(x.el);await flush();
  x.view.onSearchInput('زفت');await flush();
  assert.match(x.el.innerHTML,/مفيش نتائج في المنشورات المحملة/);
  assert.match(x.el.innerHTML,/lf-found-more/,'الزرار ظاهر مش مخفي');
  assert.match(x.el.innerHTML,/ابحث في الأقدم/);
  assert.equal(x.view.getMore(),true);
  await x.view.loadNext(x.view.getState());
  assert.match(x.el.innerHTML,/ابحث في الأقدم/,'لسه فيه صفحة تالتة');
  await x.view.loadNext(x.view.getState());
  assert.equal(x.view.getMore(),false);
  assert.match(x.el.innerHTML,/مفيش نتائج مطابقة/);
  assert.doesNotMatch(x.el.innerHTML,/lf-found-more/,'الزرار اختفى بعد آخر صفحة');
});
