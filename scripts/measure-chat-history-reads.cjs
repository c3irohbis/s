/* قياس عددي: نفس السيناريو على كود epoch 55 (الحيّ) وكود epoch 56 (الجديد).
   السيناريو: محادثة خاصة فيها 140 رسالة (آخر 40 في الرأس + 100 قديمة في 3 صفحات)،
   المستخدم يفتحها ثم يمرّ على الـ100 القديمة، ثم يخرج منها ويرجع لها مرة تانية.
   يحصي: مستمعات onSnapshot لكل رسالة قديمة (كل مستمع = قراءة مستند واحدة)،
   وصفحات getDocs (كل صفحة = قراءة لكل مستند فيها).
   ملاحظة: ده تشغيل للكود في محاكاة، مش قياس على فايربيز حقيقي. */
const vm=require('vm'),fs=require('fs'),path=require('path');
const strip=s=>s.replace(/import[\s\S]*?from "[^"]+";\n?/g,'');
const ts=ms=>({toMillis:()=>ms,getTime:()=>ms});
const doc=n=>({id:String(n).padStart(3,'0'),exists:()=>true,
  data:()=>({createdAt:ts(n),uid:'other',text:'message '+n})});
const snapshot=docs=>({docs,size:docs.length,empty:!docs.length,
  docChanges:()=>docs.map(d=>({type:'added',doc:d}))});
const flush=()=>new Promise(r=>setTimeout(r,0));
const settle=async n=>{for(let i=0;i<(n||8);i++)await flush();};

function run(codePath){
  const listeners=[],reads=[],observed=[],ios=[];
  const rows=new Map();
  const node=()=>({style:{},classList:{add(){},remove(){},toggle(){},contains:()=>false},
    getBoundingClientRect:()=>({top:0,bottom:1}),querySelector:()=>null,appendChild(){},
    remove(){},setAttribute(){},insertAdjacentHTML(){}});
  const container={...node(),scrollHeight:0,scrollTop:0,clientHeight:300,
    querySelectorAll:()=>[...rows.values()],prepend(){},
    set innerHTML(v){rows.clear()},get innerHTML(){return ''}};
  class IO{constructor(cb){this.cb=cb;ios.push(this);}observe(el){observed.push(el);}
    unobserve(){}disconnect(){}}
  const ctx={console,db:{},msgUnsub:null,currentUser:{uid:'me'},IntersectionObserver:IO,
    document:{hidden:false,
      getElementById:id=>id==='page-chat'?{classList:{contains:()=>true}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>node(),querySelectorAll:()=>[],addEventListener:()=>{}},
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
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{const r={...node(),id:'msg-'+id};
      Object.defineProperty(r,'isConnected',{get:()=>rows.get('msg-'+id)===r});
      rows.set('msg-'+id,r);cb('today');ucb(d.uid)},
    _currentChatId:'peer'};
  ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(strip(fs.readFileSync(codePath,'utf8')),ctx);
  return {ctx,listeners,reads,ios,rows};
}

(async()=>{
  const files={epoch55:path.join(__dirname,'..','release/1e454473436b8f1d4d0a57f7c5fb66ddbd6c83b843260d133579e87c3585a56b/js/chat-listener.js'),
               epoch57:path.join(__dirname,'..','js/chat-listener.js')};
  const out={};
  for(const [label,file] of Object.entries(files)){
    const f=run(file);
    await f.ctx.startChatListener('peer');await settle();
    f.listeners[0].cb(snapshot(Array.from({length:40},(_,i)=>doc(140-i))));await settle(); // رأس: 40 مستند
    let fetchedDocs=40;
    let page=0;
    for(const n of [40,40,20]){                       // السكرول لأعلى: 100 مستند في 3 صفحات
      page++;
      f.ctx._loadOlderMessages('peer');await settle();
      const base=100-(page-1)*40;
      f.reads[f.reads.length-1].resolve(snapshot(Array.from({length:n},(_,i)=>doc(base-i))));
      await settle();
      fetchedDocs+=n;
    }
    const visible=[...f.rows.values()];
    const baseListeners=f.listeners.length;
    for(const io of f.ios) for(const el of visible) io.cb([{target:el,isIntersecting:true}]);
    await settle();
    const pass1=f.listeners.length-baseListeners;      // مستمع لكل رسالة قديمة ظهرت = قراءة
    for(const io of f.ios) for(const el of visible) io.cb([{target:el,isIntersecting:false}]);
    for(const io of f.ios) for(const el of visible) io.cb([{target:el,isIntersecting:true}]);
    await settle();
    const pass2=f.listeners.length-baseListeners-pass1;
    out[label]={
      headListener:f.listeners.length?1:0,
      fetchedDocuments:fetchedDocs,
      perMessageListenersFirstPass:pass1,
      perMessageListenersSecondPass:pass2,
      documentsFirstPass:fetchedDocs+pass1,
      documentsBothPasses:fetchedDocs+pass1+pass2,
    };
  }
  console.log(JSON.stringify(out,null,1));
})();
