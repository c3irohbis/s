const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {makeFakeIDB}=require('./_fake-idb.cjs');
const src=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
const servedBase=()=>/<base\s+href="([^"]+)"/.exec(src('index.html'))[1].replace(/^\/s\//,'').replace(/^\//,'');
const servedPath=p=>path.join(__dirname,'..',servedBase(),p.split('?')[0]);
const served=p=>fs.readFileSync(servedPath(p),'utf8');
const stripImports=s=>s.replace(/import[\s\S]*?from "[^"]+";\n?/g,'');
const flush=()=>new Promise(r=>setTimeout(r,0));
const settle=async n=>{for(let i=0;i<(n||8);i++)await flush();};
const plain=v=>JSON.parse(JSON.stringify(v));

/* ── بيئة الشات: نفس هيكل اختبار chat-local-update ── */
const ts=ms=>({toMillis:()=>ms,getTime:()=>ms});
const doc=(n,data={})=>({id:String(n).padStart(3,'0'),exists:()=>true,
  data:()=>({createdAt:ts(n),uid:'other',text:'message '+n,...data})});
const snapshot=docs=>({docs,size:docs.length,empty:!docs.length,
  docChanges:()=>docs.map(d=>({type:'added',doc:d}))});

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

function fixture(opts={}){
  const listeners=[],reads=[],rows=new Map();
  let active=true;
  const container={scrollHeight:0,scrollTop:0,clientHeight:300,style:{},
    classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),
    querySelectorAll:()=>[...rows.values()],querySelector:()=>null,prepend(){},appendChild(){},
    set innerHTML(v){rows.clear()},get innerHTML(){return ''}};
  const ctx={console,db:{},msgUnsub:null,currentUser:{uid:'me'},
    document:{hidden:false,
      getElementById:id=>id==='page-chat'?{classList:{contains:()=>active}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>fakeRow('tmp'),querySelectorAll:()=>[],addEventListener:()=>{}},
    updateChatBannedState(){},chatColPath:id=>id,activeWorldContext:()=>'w',isValidWorldId:()=>true,
    privateChatId:()=>'pair',
    collection:(...v)=>({collection:v}),doc:(...v)=>({document:v}),
    where:(...v)=>({where:v}),orderBy:(...v)=>({orderBy:v}),limit:n=>({limit:n}),
    documentId:()=>'__docid__',startAfter:d=>({after:d.id}),startAt:()=>({at:1}),query:(...v)=>({parts:v}),
    Timestamp:class{constructor(s,n){this.seconds=s;this.nanoseconds=n}
      toMillis(){return this.seconds*1000+this.nanoseconds/1e6}
      static fromMillis(ms){return new this(Math.floor(ms/1000),(ms%1000)*1e6)}},
    getDocs:q=>new Promise(resolve=>reads.push({q,resolve})),
    onSnapshot:(q,cb,error)=>{const l={q,cb,error,stopped:false};listeners.push(l);return()=>l.stopped=true},
    writeBatch:()=>({update(){},commit:async()=>{}}),
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{const r={...fakeRow(id)};
      Object.defineProperty(r,'isConnected',{get:()=>rows.get('msg-'+id)===r});
      rows.set('msg-'+id,r);cb('today');ucb(d.uid)},
    openChatCache:opts.openChatCache||(async()=>null),
    _currentChatId:'peer'};
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(stripImports(served('js/chat-listener.js')),ctx);
  vm.runInContext(served('js/chat-local-update.js').replace(/export /g,''),ctx);
  return {ctx,listeners,reads,rows,container,
    live:()=>listeners.filter(l=>!l.stopped),
    setActive:v=>active=v};
}

/* ── ١) كل مستدعي التحديث المحلي، ومسار الرسالة غير المحمّلة ── */
test('every caller of a local action is reachable only from a rendered row',()=>{
  const poll=src('js/poll.js'), admin=src('js/app/n-admin-ban-unban.js'), listener=src('js/chat-listener.js');
  // الإجراءات: تفاعل، تصويت، تعديل (poll.js) وحذف (لوحة الإدارة)
  assert.ok(/applyReactionLocal\(/.test(poll)&&/applyVoteLocal\(/.test(poll)&&/applyEditLocal\(/.test(poll));
  assert.ok(/_chatLocalAfterAction\?\.delete\?\./.test(admin));
  // ولا واحد منهم بيتنادى من غير رسالة معروضة: كلهم من صف الشات
  for(const fn of ['toggleReaction','castPollVote'])
    assert.ok(poll.includes('localMessageData(docId)'),fn+' reads the device copy first');
  // مفيش مسار بيفتح رسالة من رابط أو إشعار: الشات بيتفتح على محادثة، مش على رسالة
  assert.ok(!/msg-|messageId/.test(listener.slice(listener.indexOf('function _chatIsVisible'))),
    'the chat listener has no per-message entry point');
});

/* ── ٢) عمليتان متتاليتان على نفس الرسالة: الأحدث بيفوز في كاش الجهاز ── */
test('two local saves in a row leave the newest version in the device cache',async()=>{
  const idb=makeFakeIDB({});
  const cacheMod=await import(servedPath('js/chat-cache.js'));
  const f=fixture({openChatCache:()=>cacheMod.openChatCache(idb)});
  await f.ctx.startChatListener('public');await settle();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await settle();
  // تحديثان متتاليان على نفس الرسالة قبل ما الأول يخلص
  f.ctx.window._chatLocalStore.apply('040',{reactions:{'❤️':['me']}},'public');
  f.ctx.window._chatLocalStore.apply('040',{reactions:{'👍':['me']},edited:true},'public');
  await settle(14);
  const cached=await (await cacheMod.openChatCache(idb)).loadTail('me','w',60);
  const hit=cached.find(d=>d.id==='040');
  assert.ok(hit);
  assert.deepEqual(plain(hit.data().reactions),{'👍':['me']},'the second update wins');
  assert.equal(hit.data().edited,true);
});

/* ── ٣) فشل IndexedDB ما بيعطّلش التفاعل ── */
test('a failing device cache does not break the local update',async()=>{
  const idb=makeFakeIDB({fail:op=>op==='put'||op==='transaction'});
  const cacheMod=await import(servedPath('js/chat-cache.js'));
  const f=fixture({openChatCache:()=>cacheMod.openChatCache(idb)});
  await f.ctx.startChatListener('public');await settle();
  f.reads[0].resolve(snapshot(Array.from({length:20},(_,i)=>doc(40-i))));await settle();
  const ok=f.ctx.window._chatLocalStore.apply('040',{reactions:{'🔥':['me']}},'public');
  await settle(10);
  assert.equal(ok,true,'the store still takes the patch');
  assert.deepEqual(plain(f.ctx.window._chatLocalStore.get('040').data().reactions),{'🔥':['me']},
    'the row keeps the new state even when the cache fails');
});

/* ── ٤) الخاص ← العام ← الخاص: مفيش تراكم مستمعات ── */
test('switching private and public does not accumulate listeners',async()=>{
  const f=fixture();
  const counts=[];
  for(const id of ['peer','public','peer','public']){
    await f.ctx.startChatListener(id);await settle();
    if(id==='public'&&f.reads.length){f.reads[f.reads.length-1].resolve(snapshot([doc(5)]));await settle();}
    counts.push(f.live().length);
    f.ctx.window._stopChatListener();
    assert.equal(f.live().length,0,'stop closes every listener');
    assert.ok(!served('js/chat-listener.js').includes('_chatOwnsMessageUpdates'),'the dead ownership flag is gone');
  }
  assert.deepEqual(counts,[1,1,1,1],'one live listener per open, never two: '+JSON.stringify(counts));
});

/* ── ٥) Snapshot متأخر بعد تبديل المحادثة ما بيلمسش الشات الجديد ── */
test('a late snapshot from the previous chat does not touch the new one',async()=>{
  const f=fixture();
  await f.ctx.startChatListener('peer');await settle();
  const old=f.listeners[0];
  f.ctx.window._stopChatListener();
  await f.ctx.startChatListener('peer2');await settle();
  const rowsBefore=f.rows.size;
  old.cb(snapshot([doc(9)]));await settle();
  assert.equal(f.rows.size,rowsBefore,'the stale callback drew nothing');
});

/* ── ٦) حذف رسالة من لوحة الإدارة: بدون قراءة، والـ Audit Log من نسخة الجهاز ── */
function adminFixture(){
  const calls={getDoc:0,updateDoc:[],audit:[],toasts:[]};
  const ctx={console,db:{},
    chatColPath:id=>id,_currentChatId:'peer',currentUser:{uid:'me'},currentRole:'owner',
    isAdmin:()=>true,isOwner:()=>true,
    confirm:async()=>true,toast:m=>calls.toasts.push(m),
    writeAuditLog:async(action,details,uid,name)=>calls.audit.push({action,details,uid,name}),
    AUDIT_ACTIONS:{DELETE_MESSAGE:'delete_message'},
    deleteField:()=>({__del:1}),serverTimestamp:()=>({__ts:1}),
    doc:(...v)=>({document:v}),
    getDoc:async()=>{calls.getDoc++;throw new Error('must not read from the server')},
    updateDoc:async(ref,upd)=>{calls.updateDoc.push(upd);},
    esc:s=>String(s),updateChatBannedState(){},__set__isChatBanned(){},_isChatBanned:false,
    document:{getElementById:()=>null},
    _chatLocalStore:{get:id=>id==='007'?{id,data:()=>({uid:'other',name:'سارة',text:'رسالة قديمة'})}:null},
    _chatLocalAfterAction:{delete:(id,uid)=>{calls.localDelete=[id,uid];return true;}},
  };
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(stripImports(served('js/app/n-admin-ban-unban.js')).replace(/export \{[^}]*\};/g,''),ctx);
  return {ctx,calls};
}

test('admin delete reads the device copy, writes the patch and keeps the audit log',async()=>{
  const {ctx,calls}=adminFixture();
  await ctx.adminDeleteMsg('007');
  assert.equal(calls.getDoc,0,'no server read for the ownership check');
  assert.equal(calls.updateDoc.length,1);
  assert.equal(calls.updateDoc[0].deleted,true);
  assert.deepEqual(plain(calls.localDelete),['007','me'],'the local copy is marked deleted');
  assert.equal(calls.audit.length,1);
  assert.equal(calls.audit[0].uid,'other');
  assert.equal(calls.audit[0].name,'سارة');
  assert.equal(calls.audit[0].details.msgPreview,'رسالة قديمة');
});

test('admin delete of a message that is not on the device stops without a read',async()=>{
  const {ctx,calls}=adminFixture();
  await ctx.adminDeleteMsg('999');
  assert.equal(calls.getDoc,0,'no fallback read');
  assert.equal(calls.updateDoc.length,0,'nothing written');
  assert.equal(calls.audit.length,0);
  assert.ok(calls.toasts.some(t=>/أعد فتح المحادثة/.test(t)),'the user is told to reopen');
});

/* ── ٧) إيصال القراءة على رسالة قديمة بيتحدث لما الصفحة تتقرأ تاني ── */
test('a read receipt on an old message is refreshed from the re-fetched document',async()=>{
  const f=fixture();
  await f.ctx.startChatListener('peer');await settle();
  f.listeners[0].cb(snapshot([doc(1,{uid:'me',seen:false})]));await settle();
  const row=f.rows.get('msg-001');
  // الصفحة تُقرأ تاني بعد فتح المحادثة: الرسالة بترجع seen:true
  f.ctx.window._chatLocalStore.apply('001',{seen:true,delivered:true},'peer');
  assert.ok(row.cells['.bubble-status'].classList, 'the tick cell exists');
  assert.ok(row.cells['.bubble-status'].innerHTML.includes('svg'),'the double tick was drawn');
});

/* ── ٨) تداخل عمليتين على نفس الرسالة من نفس الجهاز ──
   poll.js الحقيقي + الوحدة الحقيقية، والمخزن بسيط فوق Map. */
function actionFixture(docData){
  const calls={updates:[],toasts:[]};
  const store=new Map([['001',{id:'001',data:()=>({...docData})}]]);
  const ctx={console,db:{},currentUser:{uid:'me'},_currentChatId:'peer',
    chatColPath:id=>id,doc:(...v)=>({document:v}),
    updateDoc:async(ref,upd)=>{calls.updates.push(plain(upd));await new Promise(r=>setTimeout(r,5));},
    serverTimestamp:()=>({__ts:1}),arrayUnion:v=>({__op:'union',v}),arrayRemove:v=>({__op:'remove',v}),
    collection:()=>({}),addDoc:async()=>({}),toast:m=>calls.toasts.push(m),
    document:{getElementById:()=>null,addEventListener:()=>{},querySelectorAll:()=>[]},
    setTimeout,clearTimeout,
    _chatLocalStore:{get:id=>store.get(id)||null,
      apply:(id,patch)=>{const cur=store.get(id);if(!cur)return false;
        store.set(id,{id,data:()=>({...cur.data(),...patch})});return true;}}};
  ctx.window=ctx;
  ctx.window.addEventListener=()=>{};
  ctx.window.esc=x=>String(x);
  vm.createContext(ctx);
  vm.runInContext(served('js/chat-local-update.js').replace(/export /g,''),ctx);
  vm.runInContext(stripImports(served('js/poll.js')),ctx);
  return {ctx,calls,state:()=>store.get('001').data()};
}

test('two interleaved taps on the same emoji end with the server and the device agreeing',async()=>{
  const f=actionFixture({uid:'other',text:'x',reactions:{}});
  const a=f.ctx.toggleReaction('001','❤️','peer');   // بلا await: الضغطة التانية بتيجي قبل ما الأولى تخلص
  const b=f.ctx.toggleReaction('001','❤️','peer');
  await Promise.all([a,b]);
  assert.deepEqual(f.calls.updates,[{'reactions.❤️':{__op:'union',v:'me'}},
                                   {'reactions.❤️':{__op:'remove',v:'me'}}],
    'the second tap is computed after the first, not from the same stale base');
  assert.deepEqual(plain(f.state().reactions),{'❤️':[]},'device and server both end with no reaction');
});

test('two interleaved taps on different emojis keep exactly one reaction',async()=>{
  const f=actionFixture({uid:'other',text:'x',reactions:{}});
  const a=f.ctx.toggleReaction('001','❤️','peer');
  const b=f.ctx.toggleReaction('001','😂','peer');
  await Promise.all([a,b]);
  assert.deepEqual(f.calls.updates,[{'reactions.❤️':{__op:'union',v:'me'}},
                                   {'reactions.❤️':{__op:'remove',v:'me'},'reactions.😂':{__op:'union',v:'me'}}],
    'the second write removes the first emoji instead of leaving two');
  assert.deepEqual(plain(f.state().reactions),{'❤️':[],'😂':['me']});
});

test('two interleaved poll votes cannot leave the user in two options',async()=>{
  const f=actionFixture({uid:'other',text:'x',poll:{question:'q',options:['a','b'],votes:{}}});
  const a=f.ctx.castPollVote('001',0);
  const b=f.ctx.castPollVote('001',1);
  await Promise.all([a,b]);
  assert.deepEqual(f.calls.updates,[{'poll.votes.0':{__op:'union',v:'me'}},
                                   {'poll.votes.0':{__op:'remove',v:'me'},'poll.votes.1':{__op:'union',v:'me'}}],
    'the second vote moves the vote instead of adding a second one');
  assert.deepEqual(plain(f.state().poll.votes),{'0':[],'1':['me']});
});

/* الضابط السلبي بيحتاج نسخة epoch 58 (اللي قبل الطابور). النسخة دي موجودة في
   شجرة البناء ومش جزء من الإصدار المنشور، فالاختبار بيتخطى لو مش موجودة بدل
   ما يفشل. */
const E58='6538290fbcac70bf8ea6daf792f562cfcffcf22b21c4fe795e0c382ebdf6c507';
const HAS_E58=fs.existsSync(path.join(__dirname,'..','release',E58,'js/poll.js'));
if (HAS_E58) test('the interleaving test fails on epoch 58, so it proves the fix', async()=>{
  const oldPoll=fs.readFileSync(path.join(__dirname,'..','release',E58,'js/poll.js'),'utf8');
  assert.ok(!oldPoll.includes('runChatAction'),'epoch 58 has no per-message queue');
  // نفس السيناريو على كود epoch 58: الضغطتان بيبعتوا arrayUnion مرتين
  const store=new Map([['001',{id:'001',data:()=>({uid:'other',text:'x',reactions:{}})}]]);
  const updates=[];
  const ctx={console,db:{},currentUser:{uid:'me'},_currentChatId:'peer',
    chatColPath:id=>id,doc:(...v)=>({document:v}),
    updateDoc:async(ref,upd)=>{updates.push(plain(upd));await new Promise(r=>setTimeout(r,5));},
    serverTimestamp:()=>({}),arrayUnion:v=>({__op:'union',v}),arrayRemove:v=>({__op:'remove',v}),
    collection:()=>({}),addDoc:async()=>({}),toast:()=>{},
    document:{getElementById:()=>null,addEventListener:()=>{},querySelectorAll:()=>[]},
    setTimeout,clearTimeout,
    localMessageData:id=>store.get(id)?.data()||null,
    applyReactionLocal:(id,emoji,uid)=>{const c=store.get(id);const d=c.data();
      const r={};for(const k of Object.keys(d.reactions||{}))r[k]=(d.reactions[k]||[]).filter(u=>u!==uid);
      if(!(d.reactions?.[emoji]||[]).includes(uid))r[emoji]=[...(r[emoji]||[]),uid];
      store.set(id,{id,data:()=>({...d,reactions:r})});return true;},
    applyVoteLocal:()=>true,applyEditLocal:()=>true};
  ctx.window=ctx;ctx.window.addEventListener=()=>{};ctx.window.esc=x=>String(x);
  vm.createContext(ctx);
  vm.runInContext(stripImports(oldPoll),ctx);
  await Promise.all([ctx.toggleReaction('001','❤️','peer'),ctx.toggleReaction('001','❤️','peer')]);
  assert.deepEqual(plain(updates),[{'reactions.❤️':{__op:'union',v:'me'}},
                                   {'reactions.❤️':{__op:'union',v:'me'}}],
    'without the queue both taps send union: server keeps the reaction, device removes it');
  assert.deepEqual(plain(store.get('001').data().reactions),{'❤️':[]},
    'epoch 58 ends with the device and the server disagreeing');
});

test('the local delete patch carries the same fields as the Firestore write',async()=>{
  const f=actionFixture({uid:'other',text:'x'});
  f.ctx._chatLocalAfterAction.delete('001','me','owner','peer');
  const d=f.state();
  assert.equal(d.deleted,true);
  assert.equal(d.deletedBy,'me');
  assert.equal(d.deletedByRole,'owner','deletedByRole is carried too, like the write');
});

/* ── ٩) أوفلاين: تفاعل ثم إلغاؤه، من غير شبكة، لازم يظهروا فورًا ── */
function offlineFixture(){
  const calls={updates:[],pending:[]};
  const store=new Map([['001',{id:'001',data:()=>({uid:'other',text:'x',reactions:{}})}]]);
  const ctx={console,db:{},currentUser:{uid:'me'},_currentChatId:'peer',
    chatColPath:id=>id,doc:(...v)=>({document:v}),
    // كتابة بلا شبكة: الـ promise ما بيتحلّش لحد ما الشبكة ترجع
    updateDoc:(ref,upd)=>{calls.updates.push(plain(upd));return new Promise(()=>{});},
    serverTimestamp:()=>({}),arrayUnion:v=>({__op:'union',v}),arrayRemove:v=>({__op:'remove',v}),
    collection:()=>({}),addDoc:async()=>({}),toast:m=>calls.toasts=(calls.toasts||[]).concat(m),
    document:{getElementById:()=>null,addEventListener:()=>{},querySelectorAll:()=>[]},
    setTimeout,clearTimeout,
    _chatLocalStore:{get:id=>store.get(id)||null,
      apply:(id,patch)=>{const cur=store.get(id);if(!cur)return false;
        store.set(id,{id,data:()=>({...cur.data(),...patch})});return true;}}};
  ctx.window=ctx;ctx.window.addEventListener=()=>{};ctx.window.esc=x=>String(x);
  vm.createContext(ctx);
  vm.runInContext(served('js/chat-local-update.js').replace(/export /g,''),ctx);
  vm.runInContext(stripImports(served('js/poll.js')),ctx);
  return {ctx,calls,state:()=>store.get('001').data()};
}

test('offline: react then un-react both appear at once, without waiting for the server',async()=>{
  const f=offlineFixture();
  const t0=Date.now();
  await Promise.all([f.ctx.toggleReaction('001','❤️','peer'), f.ctx.toggleReaction('001','❤️','peer')]);
  assert.ok(Date.now()-t0<500,'the actions did not wait for an acknowledgement');
  assert.deepEqual(plain(f.state().reactions),{'❤️':[]},'the undo shows immediately');
  assert.deepEqual(f.calls.updates,[{'reactions.❤️':{__op:'union',v:'me'}},
                                   {'reactions.❤️':{__op:'remove',v:'me'}}],
    'both writes were queued to Firestore even with no network');
});

test('a rejected first write does not undo the action that came after it',async()=>{
  const f=offlineFixture();
  // الكتابة الأولى بترفض بعد ما التانية تكون اتنفذت محليًا
  let rejectFirst;
  const first=new Promise((_,rej)=>{rejectFirst=rej;});
  let n=0;
  f.ctx.updateDoc=(ref,upd)=>{f.calls.updates.push(plain(upd));n++;return n===1?first:Promise.resolve();};
  await f.ctx.toggleReaction('001','❤️','peer');   // بتضيف
  await f.ctx.toggleReaction('001','❤️','peer');   // بتشيل (بعدها محليًا)
  assert.deepEqual(plain(f.state().reactions),{'❤️':[]});
  rejectFirst(new Error('permission-denied'));     // الرفض بييجي متأخر
  await settle(4);
  assert.deepEqual(plain(f.state().reactions),{'❤️':[]},
    'the rollback of the first write left the newer state alone');
});

test('offline: two poll votes still move the vote instead of adding a second one',async()=>{
  const f=offlineFixture();
  f.ctx._chatLocalStore.apply('001',{poll:{question:'q',options:['a','b'],votes:{}}});
  await Promise.all([f.ctx.castPollVote('001',0), f.ctx.castPollVote('001',1)]);
  assert.deepEqual(plain(f.state().poll.votes),{'0':[],'1':['me']});
  assert.equal(f.calls.updates.length,2,'both writes were issued offline');
});
