/* Owner-only usage panel: reads ONE aggregate document through the gateway. No timer, no polling. */
(function () {
  'use strict';
  var OWNER = 'XHFAXG1IhZRPVOzs32dZfpMkykj1';
  var GW = 'https://bliss-gateway.cairohbis.workers.dev';
  function isOwner() { return !!(window.currentUser && window.currentUser.uid === OWNER); }
  function build() {
    if (!isOwner() || document.getElementById('usagePanelCard')) return;
    var d = document.createElement('div');
    d.id = 'usagePanelCard';
    d.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:9998;background:#101418;color:#fff;border-radius:12px;padding:10px 12px;font:13px/1.5 system-ui;direction:rtl;box-shadow:0 6px 20px rgba(0,0,0,.35);max-width:240px';
    d.innerHTML = '<div style="font-weight:700;margin-bottom:4px">استهلاك الموقع</div>' +
      '<div id="usagePanelBody" style="opacity:.8">اضغط لعرض الأرقام</div>' +
      '<button id="usagePanelBtn" style="margin-top:8px;padding:4px 10px;border-radius:8px;border:0;cursor:pointer">اقرأ الآن</button>';
    document.body.appendChild(d);
    document.getElementById('usagePanelBtn').addEventListener('click', load);
  }
  function load() {
    var b = document.getElementById('usagePanelBody');
    if (!b) return;
    var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
    b.textContent = 'جارٍ القراءة…';
    Promise.resolve()
      .then(function () { return window.currentUser.getIdToken(); })
      .then(function (tok) {
        return fetch(GW + '/v1/admin/usage', { headers: { Authorization: 'Bearer ' + tok }, cache: 'no-store' });
      })
      .then(function (r) { if (!r.ok) throw new Error('http-' + r.status); return r.json(); })
      .then(function (j) {
        var d = (j && j.data) || {};
        var ms = Math.round(((window.performance && performance.now) ? performance.now() : Date.now()) - t0);
        b.innerHTML = 'طلبات فايرستور: <b>' + (d.reads || 0) + '</b><br>جلسات: <b>' + (d.sessions || 0) +
          '</b><br>طلبات gateway: ' + (d.gateway || 0) + '<br>طلبات supabase: ' + (d.supabase || 0) +
          '<br><span style="opacity:.6">قراءة واحدة · ' + ms + ' ms</span>';
      })
      .catch(function () { b.textContent = 'تعذّرت القراءة'; });
  }
  function tick() { build(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(tick, 2500); });
  else setTimeout(tick, 2500);
  window.addEventListener('bliss-auth', function () { setTimeout(tick, 1200); });
})();
