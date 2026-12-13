/* إشعار المنشن في الشات العام: الاسم المختار من القائمة = صفر قراءات،
   المكتوب بالإيد = استعلام بادئة محدود، والشات الخاص = صفر إشعارات. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'js/app/b-fcm-notif.js'),'utf8')
  .replace(/import[\s\S]*?from\s+"[^"]+";/g,'')
  .replace(/export\s*\{[^}]*\};/g,'')
  .replace(/export function __set__fcmNotifsUnsub[^\n]*\n/,'');

function fixture(chatId){
  const docs=[], searches=[], pushes=[];
  const ctx={console};
  ctx.window=ctx;
  ctx.document={getElementById:()=>null,addEventListener:()=>{}};
  ctx.currentUser={uid:'me',getIdToken:async()=>'tok'};
  ctx.db={};
  ctx.OWNER_UID='owner';
  ctx.isAdmin=()=>false;
  ctx.isOwner=()=>false;
  ctx._currentChatId=chatId;
  ctx.uploadMedia=async()=>({secure_url:''});
  ctx.fcmSupported=()=>false;
  ctx.showForegroundNotif=()=>{};
  ctx.serverTimestamp=()=>({__ts:1});
  ctx.collection=(_db,name)=>({name});
  ctx.doc=(_db,...parts)=>({parts});
  ctx.getDoc=async()=>({exists:()=>false});
  ctx.addDoc=async(col,data)=>{docs.push({col:col.name,data});return {id:'n'+(docs.length)}};
  ctx.fetch=async(url)=>{pushes.push(String(url));return {ok:true}};
  ctx.query=()=>({});ctx.where=()=>({});ctx.orderBy=()=>({});ctx.limit=()=>({});
  ctx.onSnapshot=()=>(()=>{});ctx.getDocsFromServer=async()=>({docs:[],empty:true,size:0});
  ctx.runTransaction=async()=>{};ctx.updateDoc=async()=>{};ctx.startAfter=()=>({});ctx.documentId=()=>'id';ctx.deleteField=()=>({});
  ctx._searchWorldUsers=async(q,opts)=>{searches.push({q,opts});return ctx.__dir.filter(u=>u.name.startsWith(q));};
  ctx.__dir=[{uid:'u-mariam',name:'مريم خالد إبراهيم'},{uid:'u-omar',name:'عمر مصطفى كامل'}];
  vm.createContext(ctx);
  vm.runInContext(source,ctx);
  return {ctx,docs,searches,pushes};
}

test('العام + اسم مختار من القائمة: إشعار واحد وصفر قراءات',async()=>{
  const f=fixture('public');
  await f.ctx._notifyMentionsPublic('@مريم خالد إبراهيم إزيك', 'أحمد', [{uid:'u-mariam',name:'مريم خالد إبراهيم'}]);
  assert.equal(f.docs.length,1);
  assert.equal(f.docs[0].col,'fcmNotifications');
  assert.equal(f.docs[0].data.recipientUid,'u-mariam');
  assert.equal(f.docs[0].data.data.chatType,'mention');
  assert.equal(f.docs[0].data.data.tag,'mention_u-mariam');
  assert.equal(f.searches.length,0,'الاختيار من القائمة مايقراش');
});

test('العام + اسم مكتوب بالإيد: استعلام واحد بحد ٢٠ وإشعار للمطابقة الكاملة',async()=>{
  const f=fixture('public');
  await f.ctx._notifyMentionsPublic('@مريم خالد إبراهيم تمام', 'أحمد', []);
  assert.equal(f.searches.length,1);
  assert.equal(f.searches[0].opts.limit,20);
  assert.equal(f.docs.length,1);
  assert.equal(f.docs[0].data.recipientUid,'u-mariam');
});

test('العام + اسم مكتوب مش موجود: صفر إشعارات',async()=>{
  const f=fixture('public');
  await f.ctx._notifyMentionsPublic('@حد مش موجود خالص', 'أحمد', []);
  assert.equal(f.docs.length,0);
});

test('الشات الخاص: صفر إشعارات وصفر قراءات حتى لو اتبعت اسم مختار',async()=>{
  const f=fixture('peer-uid');
  await f.ctx._notifyMentionsPublic('@مريم خالد إبراهيم إزيك', 'أحمد', [{uid:'u-mariam',name:'مريم خالد إبراهيم'}]);
  assert.equal(f.docs.length,0);
  assert.equal(f.searches.length,0);
});

test('رسالة بدون @: صفر قراءات وصفر إشعارات',async()=>{
  const f=fixture('public');
  await f.ctx._notifyMentionsPublic('رسالة عادية', 'أحمد', []);
  assert.equal(f.docs.length,0);
  assert.equal(f.searches.length,0);
});

test('الاسم اتشال من النص بعد اختياره: مفيش إشعار',async()=>{
  const f=fixture('public');
  await f.ctx._notifyMentionsPublic('رسالة بدون الاسم', 'أحمد', [{uid:'u-mariam',name:'مريم خالد إبراهيم'}]);
  assert.equal(f.docs.length,0);
});

test('منشن لنفسي: مفيش إشعار',async()=>{
  const f=fixture('public');
  f.ctx.__dir=[{uid:'me',name:'أحمد محمد السيد'}];
  await f.ctx._notifyMentionsPublic('@أحمد محمد السيد', 'أحمد', [{uid:'me',name:'أحمد محمد السيد'}]);
  assert.equal(f.docs.length,0);
});

test('اسمين لنفس الاسم: مفيش إشعار (أأمن)',async()=>{
  const f=fixture('public');
  f.ctx.__dir=[{uid:'a1',name:'محمد علي'},{uid:'a2',name:'محمد علي'}];
  await f.ctx._notifyMentionsPublic('@محمد علي إزيك', 'أحمد', []);
  assert.equal(f.docs.length,0);
});

test('النسخة المنشورة فيها المسار والحراسة',()=>{
  const channel=JSON.parse(fs.readFileSync(path.join(root,'release-channel.json'),'utf8'));
  const served=fs.readFileSync(path.join(root,'release',channel.generation,'js/app/b-fcm-notif.js'),'utf8');
  assert.ok(served.includes('_notifyMentionsPublic'));
  assert.ok(served.includes('if (window._currentChatId !== "public") return;'));
});
