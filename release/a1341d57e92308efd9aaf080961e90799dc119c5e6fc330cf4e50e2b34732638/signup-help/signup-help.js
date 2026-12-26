/* ══════════════════════════════════════════
   مساعدة «لم يصلني رابط التحقق»
   ملف مستقل، مربوط من index.html بسطر واحد.

   شغله: بعد ما التطبيق يقول «أرسلنا رابط التأكيد»، بيظهر تحت الرسالة
   الخضرا سطر بشكل لينك. الضغط عليه بيفتح كارت خطوات (١، ٢، ٣) بيشرح
   إزاي المستخدم يلاقي الرسالة في «الرسائل غير المرغوب فيها» في جيميل.
   الكارت بيتقفل بالضغط على أي مكان برّه أو بزرار الإغلاق أو Esc.

   صفر قراءات، صفر طلبات، ومفيش أي مكتبات.
══════════════════════════════════════════ */
(function () {
  'use strict';

  /* هل السطر يستحق يظهر؟ الرسالة الخضرا بس، ووقت إرسال الرابط
     (مش وقت «تم التحقق» ولا أي رسالة خطأ). */
  function shouldShow(st) {
    if (!st || st.hidden) return false;
    if (!st.ok) return false;
    if (st.verifyLabel && /تم التحقق/.test(st.verifyLabel)) return false;
    return /رابط/.test(st.text || '');
  }

  var api = { shouldShow: shouldShow };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  var SELF = (document.currentScript && document.currentScript.src) || '';
  function asset(name) {
    try { return SELF ? new URL(name, SELF).href : name; } catch (_) { return name; }
  }

  var STEPS = [
    {
      text: 'اضغط على أيقونة القائمة (الثلاث شرطات) فوق في جيميل.',
      img: 'img/step-1.jpg', w: 294, h: 200,
      alt: 'أيقونة القائمة (الثلاث شرطات) فوق في جيميل'
    },
    {
      text: 'اختار «الرسائل غير المرغوب فيها» من القائمة.',
      img: 'img/step-2.jpg', w: 303, h: 240,
      alt: 'اختيار «الرسائل غير المرغوب فيها» من قائمة جيميل'
    },
    {
      text: 'افتح الرسالة واضغط زر «إكمال إنشاء الحساب».',
      img: 'img/step-3.jpg', w: 348, h: 150,
      alt: 'زر «إكمال إنشاء الحساب» جوه رسالة التأكيد'
    }
  ];

  var trigger = null, sheet = null, panel = null, lastFocus = null, closeTimer = 0, bodyOverflow = '';

  function buildTrigger() {
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'sshelpTrigger';
    b.className = 'sshelp-trigger';
    b.hidden = true;
    b.innerHTML = 'لم يصلني رابط التحقق <span class="sshelp-warn" aria-hidden="true">⚠️</span>';
    b.addEventListener('click', open);
    return b;
  }

  function buildSheet() {
    var wrap = document.createElement('div');
    wrap.className = 'sshelp';
    wrap.id = 'sshelpSheet';
    wrap.hidden = true;
    wrap.setAttribute('aria-hidden', 'true');

    var steps = STEPS.map(function (s, i) {
      return '<li class="sshelp-step">' +
        '<span class="sshelp-n" aria-hidden="true">' + (i + 1) + '</span>' +
        '<div class="sshelp-body">' +
          '<p class="sshelp-txt">' + s.text + '</p>' +
          '<img class="sshelp-img" src="' + asset(s.img) + '" width="' + s.w + '" height="' + s.h +
            '" alt="' + s.alt + '" loading="lazy" decoding="async">' +
        '</div>' +
      '</li>';
    }).join('');

    wrap.innerHTML =
      '<div class="sshelp-bd" data-sshelp-close></div>' +
      '<div class="sshelp-panel" role="dialog" aria-modal="true" aria-labelledby="sshelpTitle" tabindex="-1">' +
        '<div class="sshelp-grip" aria-hidden="true"></div>' +
        '<button type="button" class="sshelp-x" data-sshelp-close aria-label="إغلاق">' +
          '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
        '</button>' +
        '<h2 class="sshelp-title" id="sshelpTitle">مش لاقي رسالة التأكيد؟</h2>' +
        '<p class="sshelp-sub">الرسالة ساعات بتنزل في «الرسائل غير المرغوب فيها». اتبع الخطوات دي وهتلاقيها.</p>' +
        '<ol class="sshelp-steps">' + steps + '</ol>' +
        '<p class="sshelp-note">بعد ما تلاقيها، اضغط الرابط وارجع هنا وهندخلك الموقع تلقائيًا.</p>' +
        '<button type="button" class="sshelp-close" data-sshelp-close>تمام، هدور عليها</button>' +
      '</div>';

    wrap.addEventListener('click', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('[data-sshelp-close]')) { close(); return; }
      if (panel && !panel.contains(t)) close();
    });
    return wrap;
  }

  function open() {
    if (!sheet) return;
    clearTimeout(closeTimer);
    lastFocus = document.activeElement;
    sheet.hidden = false;
    sheet.setAttribute('aria-hidden', 'false');
    bodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    /* frame واحد عشان انتقال الـ transform يشتغل بعد ما العنصر يظهر */
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { sheet.classList.add('open'); });
    });
    if (panel) { try { panel.focus({ preventScroll: true }); } catch (_) { panel.focus(); } }
    document.addEventListener('keydown', onKey);
  }

  function close() {
    if (!sheet || sheet.hidden) return;
    sheet.classList.remove('open');
    sheet.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = bodyOverflow || '';
    clearTimeout(closeTimer);
    closeTimer = setTimeout(function () {
      if (!sheet.classList.contains('open')) sheet.hidden = true;
    }, 300);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus({ preventScroll: true }); } catch (_) {} }
  }

  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function sync() {
    if (!trigger) return;
    var alert = document.getElementById('mailAlert');
    var box = document.getElementById('mailBox');
    var verify = document.getElementById('mailVerify');
    var show = !!alert && shouldShow({
      hidden: alert.hidden,
      ok: alert.classList.contains('ok'),
      text: alert.textContent || '',
      verifyLabel: verify ? (verify.textContent || '') : ''
    }) && !!box && !box.hidden;
    if (show === !trigger.hidden) return;
    trigger.hidden = !show;
    if (!show) close();
  }

  function init() {
    var alert = document.getElementById('mailAlert');
    var box = document.getElementById('mailBox');
    if (!alert || !box) return;
    trigger = buildTrigger();
    alert.parentNode.insertBefore(trigger, alert.nextSibling);
    sheet = buildSheet();
    panel = sheet.querySelector('.sshelp-panel');
    document.body.appendChild(sheet);
    sync();
    if (typeof MutationObserver === 'function') {
      var mo = new MutationObserver(sync);
      mo.observe(alert, { attributes: true, childList: true, characterData: true, subtree: true });
      mo.observe(box, { attributes: true, attributeFilter: ['hidden'] });
      var verify = document.getElementById('mailVerify');
      if (verify) mo.observe(verify, { childList: true, characterData: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
