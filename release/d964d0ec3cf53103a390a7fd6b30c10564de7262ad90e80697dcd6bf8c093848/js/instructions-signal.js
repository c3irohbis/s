/* Instructions arrival signal: badge updates when instructions content changes, no timer.
   Same shape as js/news-client.js — Supabase Realtime postgres_changes on the instructions table. */
(function(){'use strict';if(window.InstructionsSignal)return;
let socket=null,heartbeat=null,retry=null,stopped=true,lastEmit=0,debounce=null,everConnected=false,skipEmitOnce=false;
function emit(){const now=Date.now();if(now-lastEmit<1500){clearTimeout(debounce);debounce=setTimeout(()=>{debounce=null;lastEmit=Date.now();window.dispatchEvent(new CustomEvent('instructions-signal'));},1500);return;}lastEmit=now;window.dispatchEvent(new CustomEvent('instructions-signal'));}
function disconnect(){if(heartbeat)clearInterval(heartbeat);heartbeat=null;if(socket){socket.onclose=null;try{socket.close();}catch(_){}}socket=null;if(retry)clearTimeout(retry);retry=null;}
function connect(){
  if(stopped||document.hidden||socket||!window.currentUser)return;
  const key=window.__BLISS_SHEETS_ANON_KEY||window.__BLISS_NEWS_ANON_KEY;
  if(typeof key!=='string'||!key)return;
  socket=new WebSocket('wss://bazrgebdawkjcyufhanu.supabase.co/realtime/v1/websocket?apikey='+encodeURIComponent(key)+'&vsn=1.0.0');
  const ws=socket;let ref=0;
  ws.onopen=()=>{ws.send(JSON.stringify({topic:'realtime:public:instructions',event:'phx_join',payload:{config:{broadcast:{ack:false},presence:{key:''},postgres_changes:[{event:'*',schema:'public',table:'instructions'}]}},ref:String(++ref)}));heartbeat=setInterval(()=>{if(ws.readyState===1)ws.send(JSON.stringify({topic:'phoenix',event:'heartbeat',payload:{},ref:String(++ref)}));},25000);if(everConnected&&!skipEmitOnce)setTimeout(emit,0);skipEmitOnce=false;everConnected=true;};
  ws.onmessage=(m)=>{try{const d=JSON.parse(m.data);if(d.event==='postgres_changes')emit();if(d.event==='phx_error'||d.event==='phx_close')ws.close();}catch(_){}};
  ws.onclose=()=>{if(socket!==ws)return;disconnect();if(!stopped&&!document.hidden)retry=setTimeout(connect,10000);};
  ws.onerror=()=>{try{ws.close();}catch(_){}};
}
function start(){if(!stopped)return;stopped=false;connect();}
function stop(){stopped=true;disconnect();}
document.addEventListener('visibilitychange',()=>{if(document.hidden)disconnect();else{skipEmitOnce=true;connect();}});
window.addEventListener('online',()=>connect());
window.addEventListener('bliss-auth',()=>connect());
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
window.InstructionsSignal={start,stop};
})();
