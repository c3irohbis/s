/* المنشن في الشات الخاص مقفول نهائيًا: مفيش قائمة @، مفيش استعلام مستخدمين،
   والشات العام لسه بيفتح القائمة بقراءة واحدة محدودة. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const root=path.join(__dirname,'..');
const source=fs.readFileSync(path.join(root,'js/mention.js'),'utf8').replace(/import[\s\S]*?from "[^"]+";/g,'');

function fixture(chatId){
  const calls=[];
  const handlers={};
  const input={value:'',selectionStart:0,focus(){},setSelectionRange(){},addEventListener:(t,fn)=>{handlers[t]=fn;}};
  const dropdown={style:{display:'none'},innerHTML:'',querySelectorAll:()=>[],appendChild(){}};
  const ctx={console,setTimeout,clearTimeout};
  ctx.window=ctx;
  ctx.document={
    getElementById:id=>id==='chatInput'?input:id==='mentionDropdown'?dropdown:null,
    querySelector:()=>null,
    createElement:()=>({style:{},className:'',textContent:'',setAttribute(){},addEventListener(){},appendChild(){}}),
    createDocumentFragment:()=>({appendChild(){}}),
    createTextNode:t=>({nodeValue:t}),
    addEventListener:()=>{}
  };
  ctx._currentChatId=chatId;
  ctx.currentUser={uid:'me'};
  ctx.activeWorldContext=()=>'is_1';
  ctx._searchWorldUsers=async(q,opts)=>{calls.push({q,opts});return [];};
  vm.createContext(ctx);
  vm.runInContext(source,ctx);
  return {ctx,input,dropdown,calls,type(v,pos){input.value=v;input.selectionStart=pos??v.length;handlers.input();}};
}

const tick=ms=>new Promise(r=>setTimeout(r,ms));

test('الشات الخاص: كتابة @ ما بتفتحش قائمة ولا بتعمل أي قراءة',async()=>{
  const f=fixture('peer-uid');
  f.type('@');
  await tick(30);
  assert.equal(f.calls.length,0,'مفيش استعلام على مستخدمي العالم في الخاص');
  assert.notEqual(f.dropdown.style.display,'flex');
});

test('الشات الخاص: كتابة @ ثم حروف برضه صفر قراءات',async()=>{
  const f=fixture('peer-uid');
  f.type('@مريم');
  await tick(260);
  assert.equal(f.calls.length,0);
});

test('بريق (ai) مش شات عام: صفر قراءات',async()=>{
  const f=fixture('ai');
  f.type('@');
  await tick(30);
  assert.equal(f.calls.length,0);
});

test('الشات العام: @ بيفتح القائمة بقراءة واحدة محدودة',async()=>{
  const f=fixture('public');
  f.type('@');
  await tick(60);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].opts.limit,20,'الحد ٢٠ صف');
  assert.equal(f.dropdown.style.display,'flex');
});

test('لو القائمة مفتوحة في العام ورجع للخاص، أول حرف بيقفلها',async()=>{
  const f=fixture('public');
  f.type('@');
  await tick(60);
  assert.equal(f.dropdown.style.display,'flex');
  f.ctx._currentChatId='peer-uid';
  f.type('@م');
  await tick(60);
  assert.equal(f.dropdown.style.display,'none');
});

test('النسخة المنشورة مطابقة للمصدر وفيها الحارس',()=>{
  const channel=JSON.parse(fs.readFileSync(path.join(root,'release-channel.json'),'utf8'));
  const served=fs.readFileSync(path.join(root,'release',channel.generation,'js/mention.js'),'utf8');
  assert.equal(served.replace(/import[\s\S]*?from "[^"]+";/g,''),source);
  assert.ok(served.includes('function _isPublicChat() { return window._currentChatId === "public"; }'));
});
