// مساعدة «لم يصلني رابط التحقق»: متى يظهر السطر، وإن الملفات مربوطة فعلًا.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const { shouldShow } = require('../signup-help/signup-help.js');
const channel = JSON.parse(fs.readFileSync(path.join(root, 'release-channel.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'release', channel.generation, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'signup-help/signup-help.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'signup-help/signup-help.css'), 'utf8');

test('السطر يظهر مع رسالة إرسال الرابط', () => {
  assert.equal(shouldShow({ hidden: false, ok: true,
    text: 'أرسلنا رابط التأكيد إلى بريدك. افتحه واضغط عليه، وارجع هنا وهندخلك الموقع تلقائيًا. شوف السبام لو ماظهرش.',
    verifyLabel: 'تم الإرسال ✓ (60)' }), true);
  assert.equal(shouldShow({ hidden: false, ok: true,
    text: 'تم إرسال رابط جديد. افتحه ثم ارجع هنا. شوف الوارد أو السبام.',
    verifyLabel: 'إعادة الإرسال' }), true);
});

test('السطر يختفي مع الخطأ، ومع «تم التحقق»، وقبل أي إرسال', () => {
  assert.equal(shouldShow({ hidden: true, ok: true, text: 'أرسلنا رابط التأكيد إلى بريدك.' }), false);
  assert.equal(shouldShow({ hidden: false, ok: false, text: 'تعذّر إرسال رابط التحقق، حاول مرة أخرى.' }), false);
  assert.equal(shouldShow({ hidden: false, ok: true, text: 'تم التحقق من بريدك. اضغط إنشاء الحساب.',
    verifyLabel: 'تم التحقق ✓' }), false);
  assert.equal(shouldShow({ hidden: false, ok: true, text: 'هذا البريد الإلكتروني مسجّل بالفعل.' }), false);
  assert.equal(shouldShow(null), false);
});

test('index.html بيفتح الملفين من مجلدهم، ومفيش كود جديد جوه index.html', () => {
  assert.match(entry, /<link rel="stylesheet" href="signup-help\/signup-help\.css">/);
  assert.match(entry, /<script defer src="signup-help\/signup-help\.js"><\/script>/);
  assert.doesNotMatch(entry, /sshelp-panel/);
});

test('الخطوات التلاتة موجودة بترتيبها، وكل خطوة ليها صورتها', () => {
  const order = ['اضغط على أيقونة القائمة (الثلاث شرطات) فوق في جيميل.',
    'اختار «الرسائل غير المرغوب فيها» من القائمة.',
    'افتح الرسالة واضغط زر «إكمال إنشاء الحساب».'];
  let at = -1;
  for (const line of order) {
    const next = js.indexOf(line);
    assert.ok(next > at, 'ترتيب الخطوة: ' + line);
    at = next;
  }
  for (const n of [1, 2, 3]) {
    const file = path.join(root, `signup-help/img/step-${n}.jpg`);
    const size = fs.statSync(file).size;
    assert.ok(size > 2000 && size < 40000, `حجم صورة الخطوة ${n}: ${size}`);
    assert.ok(js.includes(`img/step-${n}.jpg`), `الخطوة ${n} مربوطة بصورتها`);
  }
});

test('الكارت بيتقفل بالضغط برّه وبـ Esc', () => {
  assert.match(js, /panel\.contains\(t\)/);
  assert.match(js, /e\.key === 'Escape'/);
  assert.match(js, /data-sshelp-close/);
});

test('صفر قراءات: مفيش أي نداء Firebase أو fetch في الملف', () => {
  assert.doesNotMatch(js, /fetch\(|firebase|firestore|getDocs|onSnapshot/i);
});

test('فيه زرار إغلاق X في كورنر الكارت', () => {
  assert.match(js, /class="sshelp-x"/);
  assert.match(js, /aria-label="إغلاق"/);
  assert.match(css, /\.sshelp-x\s*\{/);
});
