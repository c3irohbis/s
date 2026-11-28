const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../js/chat-listener.js'),'utf8').replace(/import[\s\S]*?from "[^"]+";/g,'');
function fixture(){
  const listeners=[],reads=[],events={},rows=new Map();
  let active=true;
  const node=()=>({style:{},classList:{add(){},remove(){},toggle(){}},getBoundingClientRect:()=>({top:0,bottom:1}),querySelector:()=>null,appendChild(){},remove(){rows.delete(this.id)},isConnected:true});
  const container={...node(),scrollHeight:0,scrollTop:0,clientHeight:300,
    querySelectorAll:()=>[...rows.values()],prepend(){},
    set innerHTML(v){rows.clear()},get innerHTML(){return ''}};
  const ctx={console,db:{},msgUnsub:null,currentUser:{uid:'me'},
    document:{hidden:false,getElementById:id=>id==='page-chat'?{classList:{contains:()=>active}}:id==='chatMessages'?container:rows.get(id),
      createElement:()=>node(),querySelectorAll:()=>[],addEventListener:(n,f)=>events[n]=f},
    updateChatBannedState(){},chatColPath:id=>id,activeWorldContext:()=> 'w',isValidWorldId:()=>true,
    collection:(...v)=>({collection:v}),doc:(...v)=>({document:v}),
    where:(...v)=>({where:v}),orderBy:(...v)=>({orderBy:v}),limit:n=>({limit:n}),startAfter:d=>({after:d.id}),query:(...v)=>({parts:v}),
    getDocs:q=>new Promise(resolve=>reads.push({q,resolve})),
    onSnapshot:(q,cb,error)=>{const l={q,cb,error,stopped:false};listeners.push(l);return()=>l.stopped=true},
    appendChatMsg:(el,id,d,prev,cb,uid,ucb)=>{rows.set('msg-'+id,{...node(),id:'msg-'+id,text:d.text});cb('today');ucb(d.uid)},
    openChatCache:async()=>null,Timestamp:{fromMillis:ms=>({toMillis:()=>ms})},
    _currentChatId:'public'};
  ctx.window=ctx;vm.createContext(ctx);vm.runInContext(code,ctx);
  return {ctx,listeners,reads,events,rows,setActive:v=>active=v};
}
const doc=(n,time=n,data={})=>({id:String(n).padStart(3,'0'),data:()=>({createdAt:{toMillis:()=>time},uid:'other',text:'message '+n,...data}),exists:()=>true});
const snapshot=(docs,changes=docs.map(doc=>({type:'added',doc})))=>({docs,size:docs.length,empty:!docs.length,docChanges:()=>changes});



test('receipt batches query only the peer, drain deliberately, and stop if hidden',async()=>{
 const f=fixture();let commits=0,updates=0;
 f.ctx.privateChatId=()=> 'pair';
 f.ctx.writeBatch=()=>({update(){updates++},commit:async()=>{commits++}});
 await f.ctx.startChatListener('peer');
 const p=f.ctx._markMessagesSeenAsync('peer');
 assert.ok(f.reads[0].q.parts.some(p=>p.where?.[0]==='uid' && p.where[2]==='peer'));
 assert.ok(f.reads[0].q.parts.some(p=>p.limit===50));
 const batch=n=>({size:n,empty:n===0,forEach:fn=>Array.from({length:n},(_,i)=>fn({ref:i}))});
 f.reads[0].resolve(batch(50));await new Promise(r=>setImmediate(r));
 assert.equal(commits,1);assert.equal(f.reads.length,2);
 f.reads[1].resolve(batch(7));await p;assert.equal(commits,2);assert.equal(updates,57);
 const p2=f.ctx._markMessagesSeenAsync('peer');f.ctx.document.hidden=true;
 f.reads[2].resolve(batch(50));await p2;assert.equal(commits,2,'no hidden-page receipt writes');
});
