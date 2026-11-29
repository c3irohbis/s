const {test}=require('node:test');const assert=require('node:assert/strict');
const DIRS=[process.env.FIREBASE_SDK_DIR&&process.env.FIREBASE_SDK_DIR+'/node_modules','/tmp/fbtest/node_modules','.'].filter(Boolean);
let sdk=null;for(const d of DIRS){try{sdk=require(require.resolve('firebase/firestore',{paths:[d]}));break}catch(e){}}
const need=process.env.REQUIRE_REAL_SDK==='1';
test('real SDK accepts the DM list delta query shape',{skip:!sdk&&!need},async()=>{
 assert.ok(sdk,'firebase SDK required');
 const {initializeApp}=require(require.resolve('firebase/app',{paths:DIRS}));
 const db=sdk.getFirestore(initializeApp({projectId:'demo-dms',apiKey:'x'},'d'+Date.now()));
 const c=sdk.collection(db,'privateChats');
 const q=sdk.query(c,sdk.where('participants','array-contains','u1'),sdk.where('lastMessageAt','>=',new sdk.Timestamp(5,7)));
 assert.ok(q);assert.equal(typeof sdk.getCountFromServer,'function');
});
test('delta query is served by a declared privateChats index',()=>{
 const idx=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','firestore.indexes.json'),'utf8')).indexes;
 assert.ok(idx.some(i=>i.collectionGroup==='privateChats'&&i.queryScope==='COLLECTION'&&i.fields[0].fieldPath==='participants'&&i.fields[0].arrayConfig==='CONTAINS'&&i.fields[1].fieldPath==='lastMessageAt'&&i.fields[1].order==='ASCENDING'));
});
