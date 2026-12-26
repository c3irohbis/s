/* إثبات على محاكي Firestore (بدون أي حزم إضافية): استعلام واحد
   where(documentId(),"in",ids) على users/{uid}/quickNotificationStates
   بيعدّي نفس القواعد الحية، ومستخدم تاني ما يقدرش يقرأ حالات غيره.
   يتشغّل بس لما FIRESTORE_EMULATOR_HOST يكون مضبوط، مثلًا:
     java -jar cloud-firestore-emulator.jar --rules docs/firestore-rules-reference.txt --port 8085
     FIRESTORE_EMULATOR_HOST=127.0.0.1:8085 node --test tests/quick-notifications-emulator.test.cjs */
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-qn';
const DOCS = `http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents`;
const b64 = s => Buffer.from(s, 'utf8').toString('base64url');
const token = uid => b64(JSON.stringify({alg: 'none', typ: 'JWT'})) + '.' +
  b64(JSON.stringify({sub: uid, user_id: uid, email_verified: true, aud: PROJECT, iss: 'https://securetoken.google.com/' + PROJECT})) + '.';

async function call(method, url, body, auth) {
  const res = await fetch(url, {
    method,
    headers: {'Authorization': 'Bearer ' + (auth || 'owner'), 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  return {status: res.status, text};
}
const S = v => ({stringValue: v});
const B = v => ({booleanValue: v});
const ref = i => ({referenceValue: `projects/${PROJECT}/databases/(default)/documents/users/u1/quickNotificationStates/${i}`});
const batchQuery = ids => ({
  structuredQuery: {
    from: [{collectionId: 'quickNotificationStates'}],
    where: {fieldFilter: {field: {fieldPath: '__name__'}, op: 'IN', value: {arrayValue: {values: ids.map(ref)}}}}
  }
});

before(async () => {
  if (!HOST) return;
  await call('PATCH', `${DOCS}/users/u1`, {fields: {role: S('student'), worldId: S('is_1')}});
  await call('PATCH', `${DOCS}/users/u2`, {fields: {role: S('student'), worldId: S('is_1')}});
  await call('PATCH', `${DOCS}/users/u1/quickNotificationStates/n0`, {fields: {dismissed: B(true)}});
  await call('PATCH', `${DOCS}/users/u1/quickNotificationStates/n2`, {fields: {dismissed: B(true)}});
  await call('PATCH', `${DOCS}/quickNotifications/g1`, {fields: {title: S('عام'), active: B(true), audience: S('global')}});
  await call('PATCH', `${DOCS}/messages/m1`, {fields: {uid: S('u1'), worldId: S('is_1'), text: S('داخل عالمي')}});
  await call('PATCH', `${DOCS}/messages/m2`, {fields: {uid: S('u1'), worldId: S('lt_2'), text: S('عالم تاني')}});
});

test('استعلام واحد documentId() in [..] على حالات المستخدم نفسه بيعدي القواعد الحية', {skip: !HOST}, async () => {
  const r = await call('POST', `${DOCS}/users/u1:runQuery`, batchQuery(['n0', 'n1', 'n2']), token('u1'));
  assert.equal(r.status, 200);
  const rows = JSON.parse(r.text);
  assert.deepEqual(rows.filter(x => x.document).map(x => x.document.name.split('/').pop()).sort(), ['n0', 'n2']);
  assert.deepEqual(rows.filter(x => x.document).map(x => x.document.fields.dismissed.booleanValue), [true, true]);
});

test('٣٠ id في استعلام واحد بيعدي ويرجع صفر مستندات', {skip: !HOST}, async () => {
  const ids = Array.from({length: 30}, (_, i) => 'x' + i);
  const r = await call('POST', `${DOCS}/users/u1:runQuery`, batchQuery(ids), token('u1'));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).filter(x => x.document).length, 0);
});

test('مستخدم تاني ما يقدرش يقرأ حالات غيره — لا بالاستعلام ولا بالـgetDoc', {skip: !HOST}, async () => {
  assert.equal((await call('POST', `${DOCS}/users/u1:runQuery`, batchQuery(['n0']), token('u2'))).status, 403);
  assert.equal((await call('GET', `${DOCS}/users/u1/quickNotificationStates/n0`, undefined, token('u2'))).status, 403);
});

test('صاحب الحساب يقرأ مستنده هو، والزائر غير المسجّل مرفوض', {skip: !HOST}, async () => {
  assert.equal((await call('GET', `${DOCS}/users/u1/quickNotificationStates/n0`, undefined, token('u1'))).status, 200);
  const anon = await fetch(`${DOCS}/users/u1/quickNotificationStates/n0`);
  assert.equal(anon.status, 403);
});

test('مستمعا الإخطارات (العالم + العام) لسه شغالين بنفس القواعد', {skip: !HOST}, async () => {
  const world = await call('POST', `${DOCS}:runQuery`, {structuredQuery: {
    from: [{collectionId: 'quickNotifications'}],
    where: {fieldFilter: {field: {fieldPath: 'worldId'}, op: 'EQUAL', value: S('is_1')}}, limit: 10
  }}, token('u1'));
  const global = await call('POST', `${DOCS}:runQuery`, {structuredQuery: {
    from: [{collectionId: 'quickNotifications'}],
    where: {fieldFilter: {field: {fieldPath: 'audience'}, op: 'EQUAL', value: S('global')}}, limit: 10
  }}, token('u1'));
  assert.equal(world.status, 200);
  assert.equal(global.status, 200);
});

test('المحاكي شغّال على القواعد المنشورة فعلًا: عزل عوالم الشات العام مطبّق', {skip: !HOST}, async () => {
  const mine = await call('GET', `${DOCS}/messages/m1`, undefined, token('u1'));
  const other = await call('GET', `${DOCS}/messages/m2`, undefined, token('u1'));
  assert.equal(mine.status, 200, 'رسالة عالمه مقروءة');
  assert.equal(other.status, 403, 'رسالة عالم تاني مرفوضة — لو المحاكي على قواعد أقدم كانت هتعدي');
});
