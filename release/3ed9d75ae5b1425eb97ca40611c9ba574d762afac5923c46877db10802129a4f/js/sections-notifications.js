/* Durable Sections inbox, independent from legacy chat/call notifications. */
(function(){'use strict';let signature=null,gen=0,unsubscribe=null,busy=false,queued=false,seen=new Set(),bannerSeen=new Set(),ctx=null;const tab=crypto.randomUUID();
const current=()=>({uid:window.currentUser?.uid,world:window.activeWorldContext?.()});
function matches(c,g){const n=current();return g===gen&&n.uid===c.uid&&n.world===c.world;}
function banner(n,c,g){const root=document.getElementById('inAppNotifContainer');if(!root)return false;const el=document.createElement('button');el.className='ian ian-in ian-local-banner sections-local-banner';const _ce=s=>String(s==null?'':s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE0F}]/gu,'').replace(/\s{2,}/g,' ').trim();const title=document.createElement('strong'),body=document.createElement('div');title.textContent=_ce(n.title);body.textContent=_ce(n.body);el.append(title,body);el.onclick=async()=>{if(!matches(c,g)){el.remove();return}try{await SectionsAPI.request('notifications',{method:'POST',body:{action:'read',id:n.id}});if(!matches(c,g))return;window.showPage?.('page-home');window.goTab?.('tab-forum');window.openForumSection?.('tab-sections','tab-sections-content');el.remove();void refresh()}catch{}};root.append(el);setTimeout(()=>el.remove(),7000);return true;}
function render(items,c,g){window.dispatchEvent(new CustomEvent('sections-inbox',{detail:{uid:c.uid,items}}));}
async function refresh(){if(!ctx||document.hidden)return;if(busy){queued=true;return;}const c={...ctx},g=gen;busy=true;
 try{
  const [badge,inbox,pref]=await Promise.all([SectionsAPI.request('badge',{world:c.world}),SectionsAPI.request('notifications'),SectionsAPI.request('prefs')]);if(!matches(c,g))return;
  window.dispatchEvent(new CustomEvent('sections-badge',{detail:{uid:c.uid,world:c.world,count:badge.count}}));render(inbox.items,c,g);
  for(const n of inbox.items){if(!matches(c,g))break;if(!bannerSeen.has(n.id)&&!n.read_at&&!n.os_claimed_at&&pref.enabled){if(banner(n,c,g))bannerSeen.add(n.id)}if(seen.has(n.id)||n.os_claimed_at||n.read_at||!pref.enabled)continue;
   // Claim only when OS can actually be attempted; claim is not a read receipt.
   if(!window.Notification||Notification.permission!=='granted')continue;
   let reg;try{reg=await Promise.race([navigator.serviceWorker.ready,new Promise((_,bad)=>setTimeout(()=>bad(Error('sections-sw-timeout')),3000))]);}catch{continue}if(!matches(c,g))break;const claim=await SectionsAPI.request('notifications',{method:'POST',body:{action:'claim',id:n.id,context:tab}});if(!matches(c,g))continue;seen.add(n.id);if(!claim.claimed)continue;
   try{if(!matches(c,g))break;await reg.showNotification(n.title,{body:n.body,dir:'rtl',lang:'ar',tag:n.tag,data:{type:'sections',sourceId:n.item_id},requireInteraction:false});}catch{}
  }
 }catch(e){if(matches(c,g)&&(e.status===401||e.status===403))window.dispatchEvent(new Event('sections-authority-denied'));}finally{if(g===gen){busy=false;if(queued){queued=false;void refresh()}}}
}
function reset(){gen++;unsubscribe?.();unsubscribe=null;busy=false;queued=false;seen.clear();bannerSeen.clear();document.querySelectorAll('.sections-local-banner').forEach(x=>x.remove());ctx=null;window.dispatchEvent(new CustomEvent('sections-inbox',{detail:{uid:null,items:[]}}));}
function sync(){const c=current(),sig=c.uid&&c.world?c.uid+'|'+c.world:null;if(!SectionsAPI.enabled()||!sig){if(signature!==null){reset();signature=null;}return;}if(signature===sig)return;reset();signature=sig;ctx=c;unsubscribe=SectionsAPI.subscribe(refresh);void refresh();}
window.addEventListener('sections-authority-denied',()=>{document.querySelectorAll('.sections-local-banner').forEach(x=>x.remove());window.dispatchEvent(new CustomEvent('sections-inbox',{detail:{uid:null,items:[]}}));if(ctx)window.dispatchEvent(new CustomEvent('sections-badge',{detail:{uid:ctx.uid,world:ctx.world,count:0}}));});
var _syncNow=function(){try{sync()}catch(_){}};['bliss-auth','bliss-world','bliss-logout','pageshow','focus','online'].forEach(function(ev){window.addEventListener(ev,_syncNow)});_syncNow();
window.addEventListener('bliss-world-settled',function(){signature=null;_syncNow();});window.addEventListener('sections-read',refresh);document.addEventListener('visibilitychange',()=>{if(!document.hidden){sync();void refresh()}});window.SectionsNotifications={refresh};
})();
