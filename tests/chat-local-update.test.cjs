const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {makeFakeIDB}=require('./_fake-idb.cjs');
const src=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
/* الملفات تُقرأ من الـ generation اللي الموقع بيخدمه فعلًا (base في index.html)،
   مش من مجلد js/ في الجذر — علشان الاختبار يشوف نفس البايتات اللي المستخدم بيحمّلها. */
const servedBase=()=>{
  const html=src('index.html');
  return /<base\s+href="([^"]+)"/.exec(html)[1].replace(/^\/s\//,'').replace(/^\//,'');
};
const servedPath=p=>path.join(__dirname,'..',servedBase(),p.split('?')[0]);
const served=p=>fs.readFileSync(servedPath(p),'utf8');
/* نسخة epoch 55 المنشورة (ثابتة لا تتغير): تُستخدم كضابط سلبي —
   نفس الفحوص لازم تفشل عليها لو الاختبار بيقرأ الملف الصح. */
const EPOCH55='1e454473436b8f1d4d0a57f7c5fb66ddbd6c83b843260d133579e87c3585a56b';
const epoch55=p=>fs.readFileSync(path.join(__dirname,'..','release',EPOCH55,p),'utf8');
const stripImports=s=>s.replace(/import[\s\S]*?from "[^"]+";\n?/g,'');
const flush=()=>new Promise(r=>setTimeout(r,0));
const settle=async n=>{for(let i=0;i<(n||6);i++)await flush();};
/* كائنات من سياق vm آخر لها prototype مختلف: تُقارن بعد تحويل JSON */
const plain=v=>JSON.parse(JSON.stringify(v));

/* ── الوحدة النقية: نفس دلالة الكتابة في فايربيز ── */
const localCode=served('js/chat-local-update.js').replace(/export /g,'');
function pure(){
  const ctx={console};ctx.window=ctx;vm.createContext(ctx);vm.runInContext(localCode,ctx);
  return ctx;
}

test('reaction toggle mirrors arrayUnion/arrayRemove exactly',()=>{
  const m=pure();
  assert.deepEqual(plain(m.reactionsAfterToggle(undefined,'❤️','me')),{'❤️':['me']});
  assert.deepEqual(plain(m.reactionsAfterToggle({'❤️':['a','me']},'❤️','me')),{'❤️':['a']},'same emoji toggles off');
  assert.deepEqual(plain(m.reactionsAfterToggle({'❤️':['me'],'👍':['b']},'👍','me')),
    {'❤️':[],'👍':['b','me']},'switch emoji removes the old one, empty array kept');
  assert.deepEqual(plain(m.reactionsAfterToggle({'👍':['me']},'👍','me')),{'👍':[]},'no duplicate, no resurrection');
});

test('poll vote mirrors arrayUnion/arrayRemove: one vote per user',()=>{
  const m=pure();
  assert.deepEqual(plain(m.votesAfterVote(undefined,2,'me')),{'2':['me']});
  assert.deepEqual(plain(m.votesAfterVote({'0':['me'],'1':['b']},1,'me')),{'0':[],'1':['b','me']});
  assert.deepEqual(plain(m.votesAfterVote({'0':['a']},0,'me')),{'0':['a','me']},'no duplicate vote');
});

test('actions are no-ops when the message is not loaded on the device',()=>{
  const m=pure();
  assert.equal(m.localMessageData('x'),null);
  assert.equal(m.applyReactionLocal('x','❤️','me','peer'),false);
  assert.equal(m.applyVoteLocal('x',0,'me','peer'),false);
  assert.equal(m.applyEditLocal('x','hi','peer'),false);
  assert.equal(m.applyDeleteLocal('x','me','peer'),false);
});

/* ── الاختبارات بتقرأ الـ generation المخدوم، والفحص بيفرّق ── */
test('every test file is read from the generation the site serves',()=>{
  assert.match(servedBase(),/^release\/[a-f0-9]{64}\/$/,'served base is an immutable generation');
  for(const f of ['js/chat-listener.js','js/poll.js','js/chat-local-update.js','js/chat-cache.js']){
    assert.ok(fs.existsSync(servedPath(f)),'served file exists: '+f);
    assert.equal(served(f),src(f),'served copy is byte-identical to the source: '+f);
  }
  assert.ok(!servedPath('js/chat-listener.js').includes('release/'+EPOCH55),'not the epoch 55 directory');
});

test('the same checks fail on the epoch 55 file, so they discriminate',()=>{
  const old=epoch55('js/chat-listener.js');
  assert.ok(old.includes('_historyObserver'),'epoch 55 has the per-message observer');
  assert.ok(old.includes('_syncVisibleHistory'),'epoch 55 syncs visible history');
  const oldPoll=epoch55('js/poll.js');
  assert.ok(oldPoll.includes('_ensurePollListener'),'epoch 55 has the dead poll listener');
  assert.ok(oldPoll.includes('getDoc'),'epoch 55 reads the message from the server');
  assert.ok(!oldPoll.includes('chat-local-update.js'),'epoch 55 has no local-update module');
});

/* ── هيكل: مستمعات الرسائل القديمة اختفت من المصدر ── */
test('old-message listeners are gone from every file that carried them',()=>{
  const listener=src('js/chat-listener.js');
  for(const gone of ['_historyObserver','_historyStops','_historyRows','_syncVisibleHistory','IntersectionObserver'])
    assert.ok(!listener.includes(gone),'chat-listener still mentions '+gone);
  const poll=src('js/poll.js');
  for(const gone of ['_ensurePollListener','_pollListeners','_cleanupPollListeners','onSnapshot'])
    assert.ok(!poll.includes(gone),'poll.js still mentions '+gone);
  assert.ok(!src('js/chat-core.js').includes('_ensurePollListener'),'chat-core still calls the dead poll listener');
  assert.ok(!poll.includes('getDoc'),'poll.js must not read a message from the server');
  assert.ok(!src('js/app/n-admin-ban-unban.js').includes('getDoc'),'admin delete must not read the message from the server');
});

test('a private chat attaches exactly one listener: the last-forty head',async()=>{
  const f=privateFixture();
  await f.ctx.startChatListener('peer');await settle();
  assert.equal(f.listeners.length,1,'one head listener');
  f.listeners[0].cb(snapshot(Array.from({length:40},(_,i)=>doc(40-i))));await settle();
  assert.ok(f.listeners[0].q.parts.some(p=>p.limit===40),'head is forty');
  // سكرول لأعلى: صفحة أقدم تُقرأ بـ getDocs — ولا مستمع جديد لأي رسالة قديمة
  f.ctx._loadOlderMessages('peer');
  await settle();
  assert.ok(f.reads.length>0,'older page requested');
  f.reads.at(-1).resolve({docs:[doc(5)],size:1,empty:false,docChanges:()=>[]});
  await settle();
  assert.equal(f.listeners.length,1,'no per-message listener after loading older pages');
});

/* ── التحديث المحلي في الخاص: المخزَّن والصف بدون قراءة ── */
test('a reaction on an old private message updates the row with zero reads',async()=>{
  const f=privateFixture();
  await f.ctx.startChatListener('peer');await settle();
  f.listeners[0].cb(snapshot([doc(1),doc(2)]));await settle();
  const readsBefore=f.reads.length, listenersBefore=f.listeners.length;
  const row=f.rows.get('msg-001');
  assert.ok(row,'row rendered');
  const ok=f.ctx.window._chatLocalStore.apply('001',{reactions:{'❤️':['me']}},'peer');
  assert.equal(ok,true);
  assert.deepEqual(plain(f.ctx.window._chatLocalStore.get('001').data().reactions),{'❤️':['me']});
  assert.equal(f.reads.length,readsBefore,'no server read');
  assert.equal(f.listeners.length,listenersBefore,'no new listener');
  assert.deepEqual(f.chips.at(-1),['001',{'❤️':['me']}],'chips redrawn from the device');
});

test('an edit on an old private message shows the new text and the edited label',async()=>{
  const f=privateFixture();
  await f.ctx.startChatListener('peer');await settle();
  f.listeners[0].cb(snapshot([doc(1)]));await settle();
  const row=f.rows.get('msg-001');
  f.ctx.window._chatLocalStore.apply('001',{text:'نص جديد',edited:true},'peer');
  assert.equal(row.cells['.bubble-text'].textContent,'نص جديد');
  assert.ok(row.cells['.bubble-time-in'].children.some(c=>c.className==='edited-label'),'edited label');
});

test('a delete on an old private message survives a redraw as the placeholder',async()=>{
  const f=privateFixture();
  await f.ctx.startChatListener('peer');await settle();
  f.listeners[0].cb(snapshot([doc(1),doc(2)]));await settle();
  f.ctx.window._chatLocalAfterAction.delete('001','me','peer');
  assert.equal(f.rows.get('msg-001').cells['.bubble-text, .bubble-image, .poll-card'].textContent,'🗑 تم حذف هذه الرسالة');
  // إعادة الرسم تقرأ من المخزَّن: لا يرجع النص القديم
  f.ctx.window._chatRedraw();await settle();
  assert.equal(f.ctx.window._chatLocalStore.get('001').data().deleted,true);
});

/* ── الشات العام: التحديث يُحفظ في كاش الجهاز ── */
test('a public-chat action is written back to the device cache, not to the server',async()=>{
  const f=await publicFixture();
  await f.ctx.startChatListener('public');await settle();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await settle();
  const readsBefore=f.reads.length;
  f.ctx.window._chatLocalStore.apply('040',{reactions:{'👍':['me']}},'public');
  await settle(10);
  assert.equal(f.reads.length,readsBefore,'no server read');
  const cached=await (await f.cache()).loadTail('me','w',60);
  const hit=cached.find(d=>d.id==='040');
  assert.ok(hit,'message still cached');
  assert.deepEqual(plain(hit.data().reactions),{'👍':['me']},'patched data persisted on the device');
});

/* ── poll.js: التفاعل والتصويت بلا قراءة من السيرفر ── */
function pollFixture(){
  const calls={getDoc:0,updateDoc:[],applied:[]};
  const ctx={
    console,
    db:{},
    currentUser:{uid:'me'},
    _currentChatId:'peer',
    chatColPath:id=>id,
    doc:(...v)=>({document:v}),
    getDoc:async()=>{calls.getDoc++;return{exists:()=>true,data:()=>({reactions:{},poll:{question:'q',options:['a','b'],votes:{}}})};},
    updateDoc:async(ref,upd)=>{calls.updateDoc.push(upd);},
    serverTimestamp:()=>({__ts:1}),
    arrayUnion:v=>({__op:'union',v}),
    arrayRemove:v=>({__op:'remove',v}),
    collection:()=>({}),
    addDoc:async()=>({}),
    runChatAction:(key,fn)=>fn(),
    localMessageData:id=>id==='001'?{uid:'me',reactions:{'❤️':['a']},poll:{question:'q',options:['a','b'],votes:{'0':['b','me']}}}:id==='002'?{uid:'other',text:'x'}:null,
    applyReactionLocal:(id,emoji,uid)=>{if(id!=='001')return false;calls.applied.push(['reaction',id,emoji,uid]);return true;},
    applyVoteLocal:(id,idx,uid)=>{if(id!=='001')return false;calls.applied.push(['vote',id,idx,uid]);return true;},
    applyEditLocal:(id,text)=>{if(id!=='001')return false;calls.applied.push(['edit',id,text]);return true;},
    document:{getElementById:()=>null,addEventListener:()=>{},querySelectorAll:()=>[]},
    setTimeout,clearTimeout,toast:()=>{},
  };
  ctx.window=ctx;
  ctx.window.addEventListener=()=>{};
  ctx.window.esc=s=>String(s);
  vm.createContext(ctx);
  vm.runInContext(stripImports(served('js/poll.js')),ctx);
  return {ctx,calls};
}

test('a reaction on a loaded message costs no server read and updates the row locally',async()=>{
  const {ctx,calls}=pollFixture();
  await ctx.toggleReaction('001','❤️','peer');
  assert.equal(calls.getDoc,0,'no getDoc: the message is already on the device');
  assert.equal(calls.updateDoc.length,1);
  assert.deepEqual(plain(calls.updateDoc[0]),{'reactions.❤️':{__op:'union',v:'me'}});
  assert.deepEqual(plain(calls.applied),[['reaction','001','❤️','me']]);
});

test('a poll vote on a loaded message costs no server read and refreshes the card',async()=>{
  const {ctx,calls}=pollFixture();
  await ctx.castPollVote('001',1);
  assert.equal(calls.getDoc,0,'no getDoc');
  assert.equal(calls.updateDoc.length,1);
  assert.deepEqual(plain(calls.updateDoc[0]),{'poll.votes.0':{__op:'remove',v:'me'},'poll.votes.1':{__op:'union',v:'me'}});
  assert.deepEqual(plain(calls.applied),[['vote','001',1,'me']]);
});

test('a message with no reactions yet still costs no read',async()=>{
  const {ctx,calls}=pollFixture();
  await ctx.toggleReaction('002','👍','peer');
  assert.equal(calls.getDoc,0,'empty reactions is not "unloaded"');
  assert.deepEqual(plain(calls.updateDoc[0]),{'reactions.👍':{__op:'union',v:'me'}});
  assert.equal(calls.applied.length,0,'local patch no-op: 002 is not in this fake store');
});

test('an unloaded message is not written and costs no read at all',async()=>{
  const {ctx,calls}=pollFixture();
  await ctx.toggleReaction('999','❤️','peer');
  assert.equal(calls.getDoc,0,'there is no server-read fallback any more');
  assert.equal(calls.updateDoc.length,0,'nothing is written without the device copy');
  await ctx.castPollVote('999',1);
  assert.equal(calls.getDoc,0,'the vote has no fallback either');
  assert.equal(calls.updateDoc.length,0);
});

/* ── fixtures ── */
const ts=ms=>({toMillis:()=>ms,getTime:()=>ms});
const doc=(n,data={})=>({id:String(n).padStart(3,'0'),exists:()=>true,
  data:()=>({createdAt:ts(n),uid:'other',text:'message '+n,...data})});
const snapshot=(docs,changes=docs.map(d=>({type:'added',doc:d})))=>
  ({docs,size:docs.length,empty:!docs.length,docChanges:()=>changes});

function fakeRow(id){
  const cells={};
  const cell=sel=>{
    if(!cells[sel])cells[sel]={textContent:'',className:'',style:{},children:[],
      appendChild(c){this.children.push(c)},remove(){},querySelector:()=>null,
      insertAdjacentHTML(){},setAttribute(){},classList:{add(){},remove(){},toggle(){}}};
    return cells[sel];
  };
  return {id:'msg-'+id,cells,isConnected:true,style:{},dataset:{},
    classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),
    querySelector:sel=>cell(sel),querySelectorAll:()=>[],appendChild(){},remove(){},
    insertAdjacentHTML(){},setAttribute(){}};
}

function baseFixture(opts={}){
  const listeners=[],reads=[],events={},rows=new Map();
  let active=true;
  const container={scrollHeight:0,scrollTop:0,clientHeight:300,style:{},
    classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),
    querySelectorAll:()=>[...rows.values()],querySelector:()=>null,prepend(){},appendChild(){},
    set innerHTML(v){rows.clear()},get innerHTML(){return ''}};
  const ctx={console,db:{},msgUnsub:null,currentUser:{uid:'me'},
    document:{hidden:false,
      getElementById:id=>id==='page-chat'?{classList:{contains:()=>active}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>fakeRow('tmp'),querySelectorAll:()=>[],addEventListener:(n,f)=>events[n]=f},
    updateChatBannedState(){},chatColPath:id=>id,activeWorldContext:()=>'w',isValidWorldId:()=>true,
    privateChatId:()=>'pair',
    collection:(...v)=>({collection:v}),doc:(...v)=>({document:v}),
    where:(...v)=>({where:v}),orderBy:(...v)=>({orderBy:v}),limit:n=>({limit:n}),
    documentId:()=>'__docid__',
    startAfter:(tsv,id)=>({after:id}),startAt:()=>({at:1}),query:(...v)=>({parts:v}),
    Timestamp:class{constructor(s,n){this.seconds=s;this.nanoseconds=n}
      toMillis(){return this.seconds*1000+this.nanoseconds/1e6}
      static fromMillis(ms){return new this(Math.floor(ms/1000),(ms%1000)*1e6)}},
    getDocs:q=>new Promise(resolve=>reads.push({q,resolve})),
    onSnapshot:(q,cb,error)=>{const l={q,cb,error,stopped:false};listeners.push(l);return()=>l.stopped=true},
    writeBatch:()=>({update(){},commit:async()=>{}}),
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{rows.set('msg-'+id,fakeRow(id));cb('today');ucb(d.uid)},
    _currentChatId:'peer'};
  const chips=[];
  ctx._updateReactionChips=(row,id,reactions)=>{chips.push([id,plain(reactions)]);};
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(stripImports(served('js/chat-listener.js')),ctx);
  vm.runInContext(served('js/chat-local-update.js').replace(/export /g,''),ctx);
  return {ctx,listeners,reads,rows,chips,setActive:v=>active=v};
}

function privateFixture(){
  const f=baseFixture();
  f.ctx.openChatCache=async()=>null;
  return f;
}

async function publicFixture(){
  const idb=makeFakeIDB({});
  const cacheMod=await import(servedPath('js/chat-cache.js'));
  const f=baseFixture();
  f.ctx._currentChatId='public';
  f.ctx.openChatCache=()=>cacheMod.openChatCache(idb);
  // إعادة تشغيل المصدر بعد تزويد الكاش: نفس السياق يكفي لأن الدوال تقرأ window
  f.cache=()=>cacheMod.openChatCache(idb);
  return f;
}
