/* Usage counter: counts network requests on this device and sends ONE number at the end of the session.
   No timer, no polling, no retry loop. If the send fails the page does not care. */
(function () {
  'use strict';
  if (window.__blissUsage) return;
  window.__blissUsage = 1;
  var K = 'bliss-usage';
  var c = { firestore: 0, gateway: 0, supabase: 0 };
  var token = null, sent = false;
  try { var p = JSON.parse(sessionStorage.getItem(K) || 'null'); if (p && p.sent) sent = true; } catch (e) {}
  function kind(u) {
    u = String(u || '');
    if (u.indexOf('firestore.googleapis.com') > -1) return 'firestore';
    if (u.indexOf('bliss-gateway.') > -1) return 'gateway';
    if (u.indexOf('supabase.co') > -1) return 'supabase';
    return null;
  }
  function bump(k) { if (k) c[k] += 1; }
  var of = window.fetch;
  if (of) window.fetch = function (input) {
    try { bump(kind(typeof input === 'string' ? input : (input && input.url))); } catch (e) {}
    return of.apply(this, arguments);
  };
  var oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { bump(kind(u)); } catch (e) {}
    return oo.apply(this, arguments);
  };
  function grabToken() {
    try { if (window.currentUser && window.currentUser.getIdToken) window.currentUser.getIdToken().then(function (t) { token = t; }, function () {}); } catch (e) {}
  }
  function flush() {
    if (sent || !token) return;
    var fs = c.firestore, gw = c.gateway, sb = c.supabase;
    if (fs + gw + sb <= 0) return;
    sent = true;
    try { sessionStorage.setItem(K, JSON.stringify({ sent: true })); } catch (e) {}
    try {
      fetch('https://bliss-gateway.cairohbis.workers.dev/v1/usage/session', {
        method: 'POST', keepalive: true, cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ firestore: fs, gateway: gw, supabase: sb })
      }).catch(function () {});
    } catch (e) {}
  }
  document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  window.addEventListener('bliss-auth', function () { setTimeout(grabToken, 800); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { setTimeout(grabToken, 1500); });
  else setTimeout(grabToken, 1500);
  window.__blissUsageFlush = flush;
})();
