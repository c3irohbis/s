/* Notifications transport: authenticated feed RPC + invalidation on the existing *_signal tables.
   Mirrors js/sheets-client.js. No Firestore reads. */
(function(){'use strict';if(window.NotificationsAPI)return;
const ROOT='https://bliss-gateway.cairohbis.workers.dev/v1/notifications/';
let listeners=new Set(),socket=null,heartbeat=null,retry=null,stopped=true,lastEmit=0,debounce=null;
async function request(op,{method='GET',body,world,since,limit}={}){
  const user=window.currentUser;if(!user)throw Error('notifications-signed-out');
  const uid=user.uid,contextWorld=window.activeWorldContext?.(),token=await user.getIdToken(),url=new URL(ROOT+op);
  if(window.currentUser?.uid!==uid||window.activeWorldContext?.()!==contextWorld)throw Error('notifications-account-changed');
  if(world)url.searchParams.set('world',world);
  if(since)url.searchParams.set('since',since);
  if(limit)url.searchParams.set('limit',String(limit));
  const r=await fetch(url,{method,cache:'no-store',signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const j=await r.json();
  if(window.currentUser?.uid!==uid||window.activeWorldContext?.()!==contextWorld)throw Error('notifications-account-changed');
  if(!r.ok)throw Error(j?.error||'notifications-failed');
  return j.data;
}
function emit(){const now=Date.now();if(now-lastEmit<1500){clearTimeout(debounce);debounce=setTimeout(()=>{lastEmit=Date.now();for(const f of listeners)f();},1500);return;}lastEmit=now;for(const f of listeners)f();}
/* Invalidate on the four signal tables that are already in supabase_realtime and already readable by anon
   (policy <card>_signal_read, qual id = 1). Nothing new is published. */
function subscribe(fn){
  listeners.add(fn);
  if(listeners.size===1)start();
  return()=>{listeners.delete(fn);if(!listeners.size)stop();};
}
function onVisible(){if(document.visibilityState==='visible'&&!stopped)emit();}
function start(){if(!stopped)return;stopped=false;connect();heartbeat=setInterval(()=>{if(!socket||socket.readyState>1)connect();},30000);document.addEventListener('visibilitychange',onVisible);}
function stop(){stopped=true;clearInterval(heartbeat);clearTimeout(debounce);clearTimeout(retry);heartbeat=retry=null;document.removeEventListener('visibilitychange',onVisible);try{socket?.close();}catch{}socket=null;}
function connect(){
  if(stopped)return;
  try{
    const base=window.__BLISS_SHEETS_ANON_KEY;if(!base)return;
    const ws=new WebSocket('wss://bazrgebdawkjcyufhanu.supabase.co/realtime/v1/websocket?apikey='+encodeURIComponent(base)+'&vsn=1.0.0');
    socket=ws;let ref=0;
    ws.onopen=()=>{for(const t of['news_signal','sections_signal']){ws.send(JSON.stringify({topic:'realtime:public:'+t,event:'phx_join',payload:{config:{broadcast:{ack:false},presence:{key:''},postgres_changes:[{event:'UPDATE',schema:'public',table:t}]}},ref:String(++ref)}));}emit();};
    ws.onmessage=(m)=>{try{const d=JSON.parse(m.data);if(d.event==='postgres_changes')emit();}catch{}};
    ws.onclose=()=>{socket=null;if(!stopped)retry=setTimeout(connect,5000);};
    ws.onerror=()=>{try{ws.close();}catch{}};
  }catch{retry=setTimeout(connect,5000);}
}
window.NotificationsAPI={request,subscribe};
})();
