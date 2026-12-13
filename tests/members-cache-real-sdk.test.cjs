const {test}=require('node:test');const assert=require('node:assert/strict');
const DIRS=[process.env.FIREBASE_SDK_DIR&&process.env.FIREBASE_SDK_DIR+'/node_modules','/tmp/fbtest/node_modules','.'].filter(Boolean);
let sdk=null;for(const d of DIRS){try{sdk=require(require.resolve('firebase/firestore',{paths:[d]}));break}catch(e){}}
const need=process.env.REQUIRE_REAL_SDK==='1';
test('real SDK accepts the bounded directory query shapes',{skip:!sdk&&!need},async()=>{
 assert.ok(sdk,'firebase SDK required');
 const {initializeApp}=require(require.resolve('firebase/app',{paths:DIRS}));
 const app=initializeApp({projectId:'demo-directory',apiKey:'x'},'d'+Date.now());
 const db=sdk.getFirestore(app);
 const c=sdk.collection(db,'users');
 const prefix=sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy('name'),sdk.startAt('محمد'),sdk.endAt('محمد\uf8ff'),sdk.limit(20));
 const byId=sdk.query(c,sdk.where('worldId','==','w1'),sdk.where('publicId','==','444444'),sdk.limit(20));
 const page=sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy(sdk.documentId(),'asc'),sdk.limit(30));
 for(const q of [prefix,byId,page])assert.ok(q);
 assert.ok(sdk.queryEqual(prefix,sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy('name'),sdk.startAt('محمد'),sdk.endAt('محمد\uf8ff'),sdk.limit(20))));
 assert.ok(sdk.queryEqual(page,sdk.query(c,sdk.where('worldId','==','w1'),sdk.orderBy(sdk.documentId(),'asc'),sdk.limit(30))));
});
test('the declared users indexes cover the bounded directory queries',()=>{
 const idx=JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname,'..','firestore.indexes.json'),'utf8')).indexes;
 const has=fields=>idx.some(i=>i.collectionGroup==='users'&&i.queryScope==='COLLECTION'&&JSON.stringify(i.fields)===JSON.stringify(fields.map(f=>({fieldPath:f,order:'ASCENDING'}))));
 assert.ok(has(['worldId','name']),'users worldId+name index must be declared');
 assert.ok(has(['worldId','publicId']),'users worldId+publicId index must be declared');
 assert.ok(has(['worldId','createdAt','__name__']),'the existing users worldId+createdAt index stays declared');
});
