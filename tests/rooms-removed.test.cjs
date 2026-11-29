const test=require("node:test"),assert=require("node:assert/strict"),fs=require("fs"),path=require("path");
const root=path.join(__dirname,"..");
const gen=JSON.parse(fs.readFileSync(path.join(root,"release-channel.json"),"utf8")).generation;
const rel=p=>fs.readFileSync(path.join(root,"release",gen,p),"utf8");
const walk=d=>fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
const jsFiles=walk(path.join(root,"release",gen,"js")).filter(f=>f.endsWith(".js"));
test("rooms module is gone and the session cleanup moved to its own module",()=>{
  assert.ok(!fs.existsSync(path.join(root,"release",gen,"js/app/u-rooms.js")));
  assert.match(rel("js/app-main.js"),/import "\.\/app\/u-session-stop\.js";/);
  assert.doesNotMatch(rel("js/app-main.js"),/u-rooms/);
  const s=rel("js/app/u-session-stop.js");
  for(const k of ["_cleanupPollListeners","qnStopListening","_stopChatListener","__set__selfListenerUnsub","__set__fcmNotifsUnsub"])assert.ok(s.includes(k),k);
});
test("no code reads or writes the rooms collection or uses room: chat ids",()=>{
  for(const f of jsFiles){
    const t=fs.readFileSync(f,"utf8"),n=path.relative(root,f);
    if(/calls\.js$/.test(n))continue;
    assert.doesNotMatch(t,/["'`]rooms["'`]\s*[,)]/,n+" rooms collection");
    assert.doesNotMatch(t,/rooms\/\$\{/,n+" rooms path");
    assert.doesNotMatch(t,/startsWith\(["']room:|indexOf\(["']room:/,n+" room: id");
    assert.doesNotMatch(t,/_dmsGetRooms|_dmsRoomsChanged|_dmsRooms\b|renderOwnerRoomsList/,n+" rooms hooks");
  }
});
test("DM list, public chat path and forward dialog still work without rooms",()=>{
  const d=rel("js/dms-page.js");
  assert.match(d,/collection\(window\.db,\s*"privateChats"\)|"privateChats"/);
  assert.match(d,/window\._dmsGetPeerInfo/);
  assert.match(rel("js/chat-core.js"),/if \(chatId === "public"\) return "messages";/);
  assert.match(rel("js/chat-core.js"),/privateChats\/\$\{privateChatId\(chatId\)\}\/messages/);
  assert.match(rel("js/app/y-reply-fwd.js"),/forwardMsgTo\("public"/);
});
test("owner panel and background tabs have no rooms UI",()=>{
  const h=rel("index.html");
  for(const k of ["oRoomName","roomIconGrid","oCreateRoomBtn","oRoomsList",'data-bgtype="rooms"'])assert.ok(!h.includes(k),k);
  for(const f of ["css/style.css","css/dms-page.css"])assert.doesNotMatch(rel(f),/room-icon-btn|room-create-grid|dms-conv-avatar-room/);
});
test("chatColPath: public, uid, legacy room id and invalid ids",()=>{
  const src=rel("js/chat-core.js");
  const m=/function chatColPath\(chatId\) \{[\s\S]*?\n\}/.exec(src)[0];
  const f=new Function("privateChatId",m+"\nreturn chatColPath;")((id)=>"P_"+id);
  assert.equal(f("public"),"messages");
  assert.equal(f("abc123"),"privateChats/P_abc123/messages");
  for(const bad of ["room:legacy123","a/b","x y","../messages","r".repeat(300)])assert.equal(f(bad),"__invalid_chat__/none/messages",bad);
  assert.notEqual(f("room:legacy123"),"messages");
});
test("legacy room reports close as rejected without deleting a message",()=>{
  const r=rel("js/report.js");
  assert.equal((r.match(/status: "rejected" \}\);/g)||[]).length>=2,true);
  assert.doesNotMatch(r,/"rooms"/);
});
test("report.js treats only uid1_uid2 as a DM id; a legacy room id with an underscore is closed, not deleted",()=>{
  const r=rel("js/report.js");
  const m=/function _isDmChatId\(id\) \{[^\n]*\}/.exec(r)[0];
  const f=new Function(m+"\nreturn _isDmChatId;")();
  assert.equal(f("A".repeat(28)+"_"+"b".repeat(28)),true);
  for(const bad of ["room_abc","legacy_room_1","room:"+"A".repeat(28)+"_"+"b".repeat(28),"abc",null,undefined,"public","room:AbCdEfGhIjKlMnOpQrSt","AbCdEfGhIjKlMnOpQrSt"])assert.equal(f(bad),false,String(bad));
  assert.doesNotMatch(r,/chatId\.includes\("_"\)/);
});
