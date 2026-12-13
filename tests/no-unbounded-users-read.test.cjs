/* Guard: no path in the shipped app may read the whole users collection.
   A users read must be a bounded query (limit) or a count aggregation (no documents). */
const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const root=path.join(__dirname,'..');
function walk(dir,out=[]){
 for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  if(e.name==='node_modules'||e.name==='.git')continue;
  const p=path.join(dir,e.name);
  if(e.isDirectory())walk(p,out);else if(e.name.endsWith('.js'))out.push(p);
 }
 return out;
}
function matchParen(src,openIdx){
 let depth=0;
 for(let i=openIdx;i<src.length;i++){
  const c=src[i];
  if(c==='"'||c==="'"||c==='`'){const q=c;i++;while(i<src.length&&src[i]!==q){if(src[i]==='\\')i++;i++;}continue;}
  if(c==='/'&&src[i+1]==='/'){while(i<src.length&&src[i]!=='\n')i++;continue;}
  if(c==='/'&&src[i+1]==='*'){i+=2;while(i<src.length&&!(src[i]==='*'&&src[i+1]==='/'))i++;i++;continue;}
  if(c==='(')depth++;
  else if(c===')'){depth--;if(depth===0)return i;}
 }
 return -1;
}
const lineOf=(src,i)=>src.slice(0,i).split('\n').length;
function violations(file){
 const src=fs.readFileSync(file,'utf8'),bad=[];
 const re=/collection\s*\(/g;let m;
 while((m=re.exec(src))){
  const open=m.index+'collection'.length;
  const close=matchParen(src,open);
  if(close<0)continue;
  const args=src.slice(open+1,close);
  if(!/^\s*[\w.$\[\]]+\s*,\s*["'`]users["'`]\s*$/.test(args))continue;
  const pre=src.slice(0,m.index).replace(/\s+$/,'');
  if(pre.endsWith('getCountFromServer('))continue;
  if(!pre.endsWith('query(')){bad.push({file,line:lineOf(src,m.index),why:'collection(db,"users") read with no query and no limit'});continue;}
  const qOpen=pre.length-1;
  const beforeQ=src.slice(0,qOpen-5).replace(/\s+$/,'');
  if(beforeQ.endsWith('getCountFromServer('))continue;
  const qClose=matchParen(src,qOpen);
  const qText=src.slice(qOpen,qClose+1);
  if(!/\blimit\s*\(/.test(qText))bad.push({file,line:lineOf(src,m.index),why:'users query without limit()'});
 }
 return bad;
}
const servedBase=/<base\b[^>]*href=["']([^"']+)["']/i.exec(fs.readFileSync(path.join(root,'index.html'),'utf8'))[1];
const servedRoot=path.join(root,new URL(servedBase,'https://test/s/').pathname.slice(3));
const rootFiles=walk(path.join(root,'js'));
const servedFiles=walk(path.join(servedRoot,'js'));
test('every users-collection read in the app source is bounded',()=>{
 assert.ok(rootFiles.length>50,'expected the app sources to be scanned');
 const bad=rootFiles.flatMap(violations);
 assert.deepEqual(bad,[],JSON.stringify(bad,null,2));
});
test('every users-collection read in the served release copy is bounded',()=>{
 assert.ok(servedFiles.length>50,'expected the served release to be scanned');
 const bad=servedFiles.flatMap(violations);
 assert.deepEqual(bad,[],JSON.stringify(bad,null,2));
});
test('the whole-world directory reader is gone from every shipped file',()=>{
 for(const f of [...rootFiles,...servedFiles]){
  const src=fs.readFileSync(f,'utf8');
  assert.ok(!/_getWorldUsers/.test(src),f+' still exposes _getWorldUsers');
  assert.ok(!/getDocs\(\s*collection\([^)]*["']users["']\s*\)/.test(src),f+' still reads the users collection without a query');
 }
});
test('mention and member search are bounded and @ notifications are public-only and bounded',()=>{
 const mention=fs.readFileSync(path.join(root,'js/mention.js'),'utf8');
 const members=fs.readFileSync(path.join(root,'js/members-list.js'),'utf8');
 const notify=fs.readFileSync(path.join(root,'js/app/b-fcm-notif.js'),'utf8');
 assert.match(mention,/window\._searchWorldUsers\(q, \{ limit: MENTION_LIMIT \}\)/);
 assert.match(members,/window\._searchWorldUsers\(q, \{ limit: 30 \}\)/);
 /* إشعار المنشن رجع للعام بس (قرار عمر 13 ديسمبر): المسار موجود، محروس بالعام،
    وبحث الأسماء محدود بلا أي قراءة كاملة للعالم. */
 assert.match(notify,/async function _notifyMentionsPublic/);
 assert.match(notify,/if \(window\._currentChatId !== "public"\) return;/);
 assert.match(notify,/limit: MENTION_LOOKUP_LIMIT/);
 assert.ok(!/_getWorldUsers/.test(notify),'لا قراءة كاملة للعالم من مسار الإشعار');
 for(const f of ['js/chat-send.js','js/app/m-chat-send-ui.js']){
  const src=fs.readFileSync(path.join(root,f),'utf8');
  assert.match(src,/window\._notifyMentionsPublic\?\.\(/);
  assert.ok(!/_notifyMentions\(/.test(src),'النسخة القديمة اللي كانت بتقرا العالم كله ما ترجعش');
 }
});
