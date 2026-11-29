const {test}=require('node:test');const assert=require('node:assert/strict');
const DIRS=[process.env.FIREBASE_SDK_DIR&&process.env.FIREBASE_SDK_DIR+'/node_modules','/tmp/fbtest/node_modules','.'].filter(Boolean);
let sdk=null;for(const d of DIRS){try{sdk=require(require.resolve('firebase/firestore',{paths:[d]}));break}catch(e){}}
const need=process.env.REQUIRE_REAL_SDK==='1';
test('real SDK accepts the member probe and delta query shapes',{skip:!sdk&&!need},async()=>{
 assert.ok(sdk,'firebase SDK required');
 const {initializeApp}=require(require.resolve('firebase/app',{paths:DIRS}));
 const app=initializeApp({projectId:'demo-members',apiKey:'x'},'m'+Date.now());
 const db=sdk.getFirestore(app);
 const c=sdk.collection(db,'users');
 const probe=sdk.query(c,sdk.where('worldId','==','w1'));
 const delta=sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy('createdAt'),sdk.orderBy(sdk.documentId()),sdk.startAfter(new sdk.Timestamp(5,7),'u1'));
 assert.ok(probe&&delta);assert.equal(typeof sdk.getCountFromServer,'function');
 assert.ok(sdk.queryEqual(delta,sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy('createdAt'),sdk.orderBy(sdk.documentId()),sdk.startAfter(new sdk.Timestamp(5,7),'u1'))));
});
test('delta query shape is served by a declared users index (worldId ASC, createdAt ASC)',()=>{
 const idx=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','firestore.indexes.json'),'utf8')).indexes;
 const ok=idx.some(i=>i.collectionGroup==='users'&&i.queryScope==='COLLECTION'&&i.fields[0].fieldPath==='worldId'&&i.fields[0].order==='ASCENDING'&&i.fields[1].fieldPath==='createdAt'&&i.fields[1].order==='ASCENDING');
 assert.ok(ok,'users worldId+createdAt index must be declared');
});
