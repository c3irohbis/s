// Notifications feed over the Postgres inbox tables. Identity only from the gateway's verified Firebase JWT.
export async function handleNotifications(request,env,user,{rpc}){
 const reply=(status,data)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 if(!['GET','POST'].includes(request.method))return reply(405,{error:'method-not-allowed'});
 const url=new URL(request.url),op=url.pathname.split('/').at(-1);let input={};
 try{
  if(request.method==='POST'){
   const reader=request.body?.getReader();if(!reader)throw Error('invalid-input');let size=0,parts=[];
   try{for(;;){let timer;let value;try{value=await Promise.race([reader.read(),new Promise((_,bad)=>{timer=setTimeout(()=>bad(Error('body-timeout')),3000)})]);}finally{clearTimeout(timer);}if(value.done)break;size+=value.value.length;if(size>65536)return reply(413,{error:'body-limit'});parts.push(value.value);}}finally{await reader.cancel().catch(()=>{});}
   const bytes=new Uint8Array(size);let n=0;for(const p of parts){bytes.set(p,n);n+=p.length;}input=JSON.parse(new TextDecoder().decode(bytes));if(!input||typeof input!=='object'||Array.isArray(input))throw Error('invalid-input');
  }
  const world=request.method==='GET'?url.searchParams.get('world'):input.world;
  let result;
  if(op==='feed'&&request.method==='GET'){
   const since=url.searchParams.get('since');
   const limit=url.searchParams.get('limit');
   result=await rpc('notifications_feed',{p_uid:user.sub,p_world:world,p_since:since?new Date(since).toISOString():null,p_limit:limit?Number(limit):20});
  }else if(op==='mark'&&request.method==='POST'){
   const until=input.until?new Date(input.until).toISOString():null;
   result=await rpc('notifications_mark',{p_uid:user.sub,p_world:world,p_until:until});
  }else return reply(405,{error:'method-not-allowed'});
  return reply(200,{source:'supabase',complete:true,data:result});
 }catch(e){const t=String(e?.message||'');const denied=/authority-denied/.test(t),invalid=/invalid-|JSON|Unexpected/.test(t);return reply(t==='body-timeout'?408:denied?403:invalid?400:503,{error:t==='body-timeout'?'body-timeout':denied?'notifications-denied':invalid?'invalid-input':'notifications-unavailable'});}
}
