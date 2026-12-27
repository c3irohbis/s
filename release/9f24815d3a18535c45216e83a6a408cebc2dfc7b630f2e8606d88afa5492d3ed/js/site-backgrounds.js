/* ══════════════════════════════════════════
   js/site-backgrounds.js — خلفيات الموقع كله
   خلفية واحدة لكل وضع (فاتح/داكن) بتتخزن في نفس مستند التصميم:
     appSettings/themeColors  →  { bgDark: "url", bgLight: "url" }
   ▸ مفيش مستند جديد ومفيش مستمع جديد: التصميم أصلاً بيتقرا مرة واحدة في
     كل فتح (js/site-design.js)، فالخلفية بتوصل مع نفس القراءة بالظبط.
   ▸ المالك فقط بيرفع/بيشيل — نفس قاعدة Firestore بتاعة themeColors،
     والقسم نفسه مخفي عن أي حد تاني.
   ▸ مفيش خلفية مخصصة → الصورة الأصلية (bg-night في الداكن / bg-light في الفاتح).
   ▸ الكتابة بترفع الإصدار v في معاملة، فالنسخة القديمة بتترفض زي أي تصميم.
   ══════════════════════════════════════════ */

const CACHE_KEY = "_siteDesignCache";   // نفس كاش التصميم — مفيش كاش تاني ومفيش قراءة زيادة
let _cfg = null;
let _selTheme = null;                   // الوضع المختار في اللوحة (null = وضع الواجهة الحالي)

const _themeNow = () => document.documentElement.classList.contains("theme-light") ? "light" : "dark";
const _pick = (cfg, theme) => {
  if (!cfg) return "";
  const v = theme === "light" ? cfg.bgLight : cfg.bgDark;
  return typeof v === "string" ? v : "";
};

/* التطبيق: متغير inline على <html> عشان يغلب قواعد الثيم مهما كان ترتيب التحميل.
   لو مفيش خلفية مخصصة للوضع الحالي، المتغير بيتشال والصورة الأصلية بترجع. */
function _apply() {
  const el = document.documentElement;
  const url = _pick(_cfg, _themeNow());
  try {
    if (url) el.style.setProperty("--bt-page-photo", 'url("' + url.replace(/"/g, "%22") + '")');
    else el.style.removeProperty("--bt-page-photo");
  } catch (e) {}
}

/* تسخين الصورتين مرة واحدة لكل رابط، فالتبديل بين الوضعين يبقى فوري */
const _warmed = new Set();
function _warm() {
  ["light", "dark"].forEach(t => {
    const u = _pick(_cfg, t);
    if (u && !_warmed.has(u)) { _warmed.add(u); try { const im = new Image(); im.decoding = "async"; im.src = u; } catch (e) {} }
  });
}

function _syncTabs() {
  const t = _selTheme || _themeNow();
  document.querySelectorAll("[data-sitebgtheme]").forEach(b => b.classList.toggle("active", b.dataset.sitebgtheme === t));
}

/* النقطة اللي js/site-design.js بينادي عليها مع كل تطبيق تصميم (كاش أو snapshot) */
function applySiteBg(cfg) {
  _cfg = cfg || null;
  _warm();
  _apply();
  _syncTabs();
}
window.__blissApplySiteBg = applySiteBg;

/* تبديل الوضع: إعادة تطبيق فورية من غير أي قراءة */
try {
  let last = _themeNow();
  new MutationObserver(() => {
    const t = _themeNow();
    if (t === last) return;
    last = t;
    _apply();
    _syncTabs();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
} catch (e) {}

/* أول رسم: من كاش التصميم المحلي (نفس اللي site-design.js بيكتبه) — صفر قراءات */
try { applySiteBg(JSON.parse(localStorage.getItem(CACHE_KEY) || "null")); } catch (e) {}

function selectSiteBgTheme(btn) {
  _selTheme = btn.dataset.sitebgtheme;
  _syncTabs();
}
window.selectSiteBgTheme = selectSiteBgTheme;

/* ── إظهار قسم «خلفيات الموقع» للمالك فقط (مخفي افتراضيًا لأي حد تاني) ── */
function _gate() {
  const el = document.getElementById("siteBgItem");
  if (!el) return;
  el.style.display = (window.isOwner && window.isOwner()) ? "" : "none";
}
function _watchOwnerPage() {
  const pg = document.getElementById("page-owner");
  if (!pg) { setTimeout(_watchOwnerPage, 500); return; }
  new MutationObserver(_gate).observe(pg, { attributes: true, attributeFilter: ["class"] });
  _gate();
}
_watchOwnerPage();
setTimeout(_gate, 2500);   // شبكة أمان لو الصلاحية وصلت بعد فتح الصفحة

/* ── الرفع: نفس مسار الرفع الموقّع المستخدم في خلفيات الشات ── */
async function uploadSiteBg() {
  const toast = window.toast;
  if (!(window.isOwner && window.isOwner())) { if (toast) toast("غير مصرح", "error"); return; }
  const file = document.getElementById("siteBgFileInput")?.files?.[0];
  if (!file) { if (toast) toast("اختر صورة أولاً", "warn"); return; }
  if (!file.type.startsWith("image/")) { if (toast) toast("يجب أن يكون ملف صورة", "error"); return; }
  if (file.size > 5 * 1024 * 1024) { if (toast) toast("الصورة أكبر من 5MB", "error"); return; }
  const theme = _selTheme || _themeNow();
  const btn = document.getElementById("siteBgUploadBtn");
  if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ الرفع...'; }
  try {
    const { url } = await window.uploadToCloudinaryWithProgress(file, () => {});
    const ok = await window.__blissSaveSiteBg(theme, url);
    if (ok && toast) toast("✅ تم تطبيق خلفية الموقع " + (theme === "light" ? "الفاتح" : "الداكن") + " على الجميع");
  } catch (e) {
    if (toast) toast("فشل رفع الخلفية", "error");
    console.error(e);
  } finally {
    if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fa-solid fa-upload"></i> رفع وتطبيق'; }
    const fi = document.getElementById("siteBgFileInput");
    if (fi) fi.value = "";
  }
}
window.uploadSiteBg = uploadSiteBg;

async function removeSiteBg() {
  const toast = window.toast;
  if (!(window.isOwner && window.isOwner())) { if (toast) toast("غير مصرح", "error"); return; }
  const theme = _selTheme || _themeNow();
  try {
    const ok = await window.__blissSaveSiteBg(theme, "");
    if (ok && toast) toast("✅ تمت إزالة خلفية الموقع " + (theme === "light" ? "الفاتح" : "الداكن"));
  } catch (e) {
    if (toast) toast("فشل إزالة الخلفية", "error");
  }
}
window.removeSiteBg = removeSiteBg;
