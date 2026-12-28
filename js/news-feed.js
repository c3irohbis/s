/* News-only UI, no Firestore dependency or fallback. */
(function(){'use strict';let gen=0,unsub=null,ctx=null,next=null,viewToken=null,loading=false,queued=false,mutation=null,newestId=null,pages=0;
const shown=()=>{const e=document.getElementById('tab-news-content');return !!e&&e.style.display!=='none'&&e.getClientRects().length>0&&!document.hidden};
const current=()=>({uid:window.currentUser?.uid,world:window.activeWorldContext?.()});
function stop(){gen++;unsub?.();unsub=null;ctx=null;next=null;viewToken=null;loading=false;queued=false;newestId=null;pages=0;}
function valid(g,c){const n=current();return g===gen&&c.uid===n.uid&&c.world===n.world&&shown()}
function render(data,g,c,append){const list=document.getElementById('newsList');if(!list)return;if(!append)list.replaceChildren();list.dataset.newsSig=c.uid+'|'+c.world;list.querySelector('.news-next')?.remove();
 for(const d of data.items){const card=document.createElement('div');card.className='news-card';const badge=document.createElement('div');badge.className='news-badge';badge.textContent='إعلان رسمي';const title=document.createElement('div');title.className='news-title';title.textContent=d.title;const body=document.createElement('div');body.className='news-body';body.textContent=d.body;const date=document.createElement('div');date.className='news-date';date.textContent=new Date(d.created_at).toLocaleDateString('ar-EG',{day:'numeric',month:'long',year:'numeric'});card.append(badge,title,body,date);
 if(window.isAdmin?.()){const del=document.createElement('button');del.className='btn btn-danger news-delete';del.textContent='حذف';del.onclick=async()=>{if(!valid(g,c))return;const ok=window._appConfirm?await window._appConfirm('تأكيد الحذف','هل أنت متأكد من حذف هذا العنصر؟ لا يمكن التراجع.'):false;if(!ok||!valid(g,c))return;del.disabled=true;try{await NewsAPI.request('mutate',{method:'POST',body:{world:c.world,action:'delete',id:d.id,expectedRevision:d.revision,requestId:crypto.randomUUID()}});if(valid(g,c)){window.toast?.('تم الحذف');await load(false)}}catch{window.toast?.('فشل الحذف','error')}finally{del.disabled=false}};card.append(del)}list.append(card);
 }
 if(!list.children.length){const empty=document.createElement('div');empty.className='empty-state';empty.textContent='لم تتم الإضافة بعد';list.append(empty)}
 next=data.nextCursor;viewToken=data.viewToken;
 if(next&&pages<5){const b=document.createElement('button');b.className='btn news-next';b.textContent='التالي';b.onclick=()=>load(true);list.append(b)}
 else if(next&&pages>=5){const cap=document.createElement('div');cap.className='empty-state';cap.textContent='وصلت لآخر ١٠٠ خبر';list.append(cap)}
 window.__newsLoadedSnapshot={uid:c.uid,world:c.world,at:Date.now(),rows:[...(append&&window.__newsLoadedSnapshot?.uid===c.uid&&window.__newsLoadedSnapshot?.world===c.world?window.__newsLoadedSnapshot.rows:[]),...data.items.map(x=>({title:x.title,body:x.body,date:x.created_at}))]};
}
async function load(append=false){if(!ctx)return;if(loading){if(!append)queued=true;return;}const c={...ctx},g=gen;loading=true;const list=document.getElementById('newsList');if(!append&&(!list.querySelector('.news-card')||list.dataset.newsSig!==c.uid+'|'+c.world))list.innerHTML='<div class="spinner"></div>';
 try{const data=await NewsAPI.request('list',{world:c.world,cursor:append?next:null});if(!valid(g,c))return;if(!Array.isArray(data.items)||data.items.length>20||!data.viewToken||data.items.some(x=>x.world_id!==c.world))throw Error('news-response');render(data,g,c,append);pages=append?pages+1:1;
 var firstId=(data.items[0]&&data.items[0].id)||null;
 if(!append&&firstId&&firstId!==newestId){await NewsAPI.request('read',{method:'POST',body:{world:c.world,viewToken:data.viewToken}});window.dispatchEvent(new Event('news-read'));}
 if(firstId)newestId=firstId;}
 catch(e){if(valid(g,c)){if(e.status===401||e.status===403){list.replaceChildren();delete window.__newsLoadedSnapshot;next=null;viewToken=null;window.dispatchEvent(new Event('news-authority-denied'));}else if(list.dataset.newsSig!==c.uid+'|'+c.world||!list.querySelector('.news-card'))list.innerHTML='<div class="empty-state">تعذر تحميل الأخبار. أعد فتح الكارت للمحاولة.</div>';else window.toast?.('تعذر تحديث الأخبار','error')}}finally{if(g===gen){loading=false;if(queued){queued=false;void load(false)}}}
}
function sync(){const c=current();const list=document.getElementById('newsList');if(list?.dataset.newsSig&&list.dataset.newsSig!==c.uid+'|'+c.world){list.replaceChildren();delete list.dataset.newsSig;delete window.__newsLoadedSnapshot;}if(!NewsAPI.enabled()||!shown()||!c.uid||!c.world){stop();return}if(ctx?.uid===c.uid&&ctx?.world===c.world)return;stop();ctx=c;unsub=NewsAPI.subscribe(()=>load(false));void load(false)}
async function add(fields,{world,requestId,id}={}){const c=current();if(!c.uid||!world)throw Error('news-context');const signature=JSON.stringify({uid:c.uid,world,title:fields.title,body:fields.body});if(!mutation||mutation.signature!==signature)mutation={signature,id:id||crypto.randomUUID(),requestId:requestId||crypto.randomUUID()};const result=await NewsAPI.request('mutate',{method:'POST',body:{world,action:'create',title:fields.title,body:fields.body,id:mutation.id,requestId:mutation.requestId}});mutation=null;if(ctx&&shown())void load(false);return result;}
window.addEventListener('news-authority-denied',()=>{document.getElementById('newsList')?.replaceChildren();delete window.__newsLoadedSnapshot;next=null;viewToken=null;});
window.NewsFeed={sync,stop,add,refresh:()=>load(false)};
})();
