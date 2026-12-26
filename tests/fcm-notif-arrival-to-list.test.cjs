/* Guard: الإشعار الجديد (وصول حقيقي، بما فيهم غير المقروء اللي بيوصل وقت
   الدخول) لازم يدخل قائمة الإشعارات والشارة مباشرة — مش بانر لوحده.
   الوصول كله بيعدي على _fcmShow، فلازم _fcmShow تنادي window._npAddNotif
   قبل البانر وتخرج. السبب اللي الملف ده بيحميه: showInAppNotif محلية في
   b-fcm-notif.js، فالـ patch اللي notif-panel.js بيحطه على
   window.showInAppNotif مش بيوصلها، وكان الإشعار يظهر بانر ومايدخلش القائمة
   ولا الشارة غير في الفتح اللي بعده. */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../js/app/b-fcm-notif.js'), 'utf8');

function fnBody(name) {
  const i = src.indexOf('function ' + name + '(');
  assert.notEqual(i, -1, name + ' مش موجودة');
  const start = src.indexOf('{', i);
  let depth = 0;
  for (let k = start; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') { depth--; if (!depth) return src.slice(start, k + 1); }
  }
  throw new Error('unbalanced ' + name);
}

test('وصول إشعار جديد بيدخل القائمة والشارة ويظهر بانره', () => {
  const b = fnBody('_fcmShow');
  const add = b.indexOf('_npAddNotif');
  const banner = b.indexOf('showInAppNotif(');
  assert.notEqual(add, -1, '_fcmShow لازم تنادي _npAddNotif');
  assert.notEqual(banner, -1, 'والبانر بيفضل يظهر مع القائمة');
  assert.ok(add < banner, 'الإضافة للقائمة قبل البانر');
  assert.ok(!/return;/.test(b.slice(add, banner)), 'مافيش خروج قبل البانر');
  assert.ok(/_npMarkRead/.test(b.slice(banner)), 'ضغط البانر بيعلم السطر مقروء في القائمة');
});

test('الإشعار الواصل من الـlistener بيعدي على _fcmShow', () => {
  const b = fnBody('_startNotifListener');
  assert.ok(/_fcmShow\(/.test(b), 'الإشعار الجديد لازم يتعرض من خلال _fcmShow');
  assert.ok(/_fcmAddPending\(/.test(b), 'ولازم يتخزن على الجهاز قبل كده');
});

test('الفتح المتكرر بيعرض من نسخة الجهاز بصفر قراءة', () => {
  const b = fnBody('_fcmReplay');
  assert.ok(/_npAddNotif/.test(b), 'الفتح المتكرر بيدخل القائمة');
  assert.ok(!/getDoc/.test(b), 'الفتح المتكرر مفيش فيه قراءة');
});

test('فتح القائمة بيتشال من نسخة الجهاز ويعلم مقروء على السيرفر', () => {
  const i = src.indexOf('window._npMarkPendingSeen');
  assert.notEqual(i, -1);
  const b = src.slice(i, i + 600);
  assert.ok(/_fcmSavePending\(uid, \[\]\)/.test(b), 'نسخة الجهاز بتتفرغ');
  assert.ok(/read: true/.test(b), 'ويتعلم مقروء على السيرفر');
});
