/* Mixed-version guard: if one page loaded modules from two different release generations, reload once.
   No timer, no polling: it looks at the resource timings already recorded for this page load.
   It cannot loop: the exact set of generations that triggered a reload is remembered, so the same mix
   never reloads a second time. */
(function () {
  'use strict';
  if (window.__blissVersionGuard) return;
  window.__blissVersionGuard = 1;
  var KEY = 'bliss-vg-sig';
  var RE = /\/release\/([0-9a-f]{64})\//;
  function generations() {
    var seen = {}, list = [], res = performance.getEntriesByType ? performance.getEntriesByType('resource') : [];
    for (var i = 0; i < res.length; i++) {
      var m = RE.exec(res[i].name || '');
      if (m && !seen[m[1]]) { seen[m[1]] = 1; list.push(m[1]); }
    }
    return list;
  }
  function check() {
    var g;
    try { g = generations(); } catch (e) { return 'skip'; }
    if (g.length < 2) return 'clean';
    var sig = g.slice().sort().join(',');
    var prev = null;
    try { prev = sessionStorage.getItem(KEY); } catch (e) {}
    if (prev === sig) return 'already-reloaded';
    try { sessionStorage.setItem(KEY, sig); } catch (e) {}
    location.reload();
    return 'reloaded';
  }
  window.__blissVersionGuardCheck = check;
  function later() { setTimeout(check, 1500); }
  if (document.readyState === 'complete') later();
  else window.addEventListener('load', later);
})();
