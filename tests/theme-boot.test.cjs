// الثيم قبل أول رسم: السكربت الصغير في الـ head لازم يحدد الوضع قبل ما الصفحة ترسم.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const root = path.join(__dirname, '..');
const channel = JSON.parse(fs.readFileSync(path.join(root, 'release-channel.json'), 'utf8'));
const entry = fs.readFileSync(path.join(root, 'release', channel.generation, 'index.html'), 'utf8');
const modal = fs.readFileSync(path.join(root, 'js/settings-modal.js'), 'utf8');

test('السكربت بيدخل الثيم قبل أي ستايل شيت (يعني قبل أول رسم)', () => {
  const bootAt = entry.indexOf('app_theme');
  const firstCss = entry.search(/<link[^>]+rel="stylesheet"/i);
  assert.ok(bootAt > 0, 'لاقينا كود الثيم في الـ head');
  assert.ok(firstCss > 0, 'فيه ستايل شيت');
  assert.ok(bootAt < firstCss, 'كود الثيم قبل أول ستايل شيت');
  const head = entry.slice(0, entry.indexOf('</head>'));
  assert.ok(head.includes('app_theme'), 'الكود جوه الـ head');
});

test('السكربت بيقرأ اختيار الجهاز، وقفل الوضع الفاتح، ووضع النظام', () => {
  const head = entry.slice(0, entry.indexOf('</head>'));
  assert.match(head, /localStorage\.getItem\("app_theme"\)/);
  assert.match(head, /_lightLocked/);
  assert.match(head, /prefers-color-scheme: light/);
  assert.match(head, /theme-light/);
});

test('السكربت الصغير مبيعملش أي قراءة بيانات أو طلبات', () => {
  const head = entry.slice(0, entry.indexOf('</head>'));
  const start = head.indexOf('<script>');
  const snippet = head.slice(start, head.indexOf('</script>', start));
  assert.ok(snippet.length < 900, 'السكربت صغير: ' + snippet.length);
  assert.doesNotMatch(snippet, /fetch\(|firebase|firestore|getDocs|onSnapshot/i);
});

test('المنطق الحقيقي فضل في ملفه: settings-modal.js هو اللي بيحفظ ويقرأ app_theme', () => {
  assert.match(modal, /THEME_KEY\s*=\s*"app_theme"/);
  assert.match(modal, /localStorage\.setItem\(THEME_KEY, theme\)/);
  assert.match(modal, /prefers-color-scheme: light/);
});
