/* ══════════════════════════════════════════════════════════════
   js/data-metrics.js — عدّادات القياس على الجهاز + قسم لوحة المالك
   ══════════════════════════════════════════════════════════════
   بيقيس الأبعاد اللي الـ Worker مش شايفها:
     • طلبات البوابة من المتصفح (عدد + مسار + 304)
     • Realtime: اتصالات، اشتراكات (phx_join)، رسائل، إغلاقات
     • كاش الجهاز: من العدّادات الموجودة أصلًا في firestore-safe
   Firestore نفسه (نداءات/مستندات/مستمعات/كتابات) بيتقاس في js/firestore-safe.js
   على نفس الكائن __blissReadAudit.

   قواعد صارمة:
   • صفر تغيير في السلوك: الغلاف بينادي الدالة الأصلية بنفس المعاملات وبيرجّع نفس القيمة.
   • أي خطأ في العدّ بيتبلع — القياس ما بيكسرش التطبيق أبدًا.
   • مفيش أي إرسال للخادم إلا لما المالك يضغط "تحديث" (قراءة /v1/health بتوكنه).
   • الأرقام تخص هذه الصفحة/الجهاز، وأرقام الـ Worker لكل نسخة تنفيذ — مش عالمية.
   ══════════════════════════════════════════════════════════════ */
(function () {
  "use strict";
  if (window.__blissMetrics) return;

  var GW_HOST = "bliss-gateway.cairohbis.workers.dev";
  var M = {
    startedAt: Date.now(),
    gateway: { total: 0, notModified: 0, byRoute: {} },
    realtime: { connections: 0, subscriptions: 0, messages: 0, closes: 0 }
  };

  function bump(map, key) {
    try {
      if (!key) return;
      if (Object.prototype.hasOwnProperty.call(map, key)) { map[key]++; return; }
      if (Object.keys(map).length < 100) map[key] = 1;
    } catch (_) {}
  }

  function routeOf(url) {
    try {
      var u = new URL(url, location.href);
      return u.pathname;
    } catch (_) { return "unknown"; }
  }

  /* ── 1) طلبات البوابة: غلاف على fetch ── */
  try {
    var _fetch = window.fetch;
    if (typeof _fetch === "function") {
      window.fetch = function (input, init) {
        var url = "";
        try { url = (typeof input === "string") ? input : (input && input.url) || ""; } catch (_) {}
        var counted = url.indexOf(GW_HOST) !== -1 && url.indexOf("/v1/health") === -1;
        if (!counted) return _fetch.apply(this, arguments);
        M.gateway.total++;
        bump(M.gateway.byRoute, routeOf(url));
        var p = _fetch.apply(this, arguments);
        try {
          p.then(function (r) { try { if (r && r.status === 304) M.gateway.notModified++; } catch (_) {} },
                 function () {});
        } catch (_) {}
        return p;
      };
    }
  } catch (_) {}

  /* ── 2) Realtime: غلاف على WebSocket ── */
  try {
    var _WS = window.WebSocket;
    if (typeof _WS === "function") {
      var W = function (url, protocols) {
        var ws = (protocols === undefined) ? new _WS(url) : new _WS(url, protocols);
        try {
          M.realtime.connections++;
          var send = ws.send;
          ws.send = function (data) {
            try {
              if (typeof data === "string" && data.indexOf("phx_join") !== -1) M.realtime.subscriptions++;
            } catch (_) {}
            return send.apply(ws, arguments);
          };
          ws.addEventListener("message", function () { try { M.realtime.messages++; } catch (_) {} });
          ws.addEventListener("close", function () { try { M.realtime.closes++; } catch (_) {} });
        } catch (_) {}
        return ws;
      };
      W.prototype = _WS.prototype;
      ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) {
        try { if (k in _WS) W[k] = _WS[k]; } catch (_) {}
      });
      window.WebSocket = W;
    }
  } catch (_) {}

  /* ── 3) اللقطة: كل بُعد لوحده، مفيش مجموع واحد ── */
  function firestore() {
    var a = window.__blissReadAudit || {};
    var fs = a.fs || {};
    return {
      getDoc: fs.getDoc || 0,
      getDocs: fs.getDocs || 0,
      getCount: fs.getCount || 0,
      listeners: fs.listeners || 0,
      snapshots: fs.snapshots || 0,
      docsRead: fs.docsRead || 0,
      writes: fs.writes || 0
    };
  }

  function snapshot() {
    return {
      scope: "this-device-session",
      startedAt: M.startedAt,
      uptimeMs: Date.now() - M.startedAt,
      firestore: firestore(),
      gateway: { total: M.gateway.total, notModified: M.gateway.notModified, byRoute: Object.assign({}, M.gateway.byRoute) },
      realtime: {
        connections: M.realtime.connections,
        subscriptions: M.realtime.subscriptions,
        messages: M.realtime.messages,
        closes: M.realtime.closes,
        reconnects: Math.max(0, M.realtime.connections - 1)
      },
      deviceCache: {
        prefsDisk: (window.__blissReadAudit && window.__blissReadAudit.prefsDisk) || 0,
        prefsMemory: (window.__blissReadAudit && window.__blissReadAudit.prefsMemory) || 0,
        prefsServer: (window.__blissReadAudit && window.__blissReadAudit.prefsServer) || 0
      }
    };
  }

  /* ── 4) قسم لوحة المالك ── */
  var _workerMetrics = null;

  function row(label, value) {
    return '<div style="display:flex;justify-content:space-between;gap:12px;padding:4px 0;border-bottom:1px solid rgba(255,255,255,.06)">' +
      '<span style="opacity:.75">' + label + '</span><b dir="ltr">' + value + '</b></div>';
  }

  function block(title, pairs) {
    var html = '<div style="margin:10px 0"><div style="font-weight:700;margin-bottom:4px">' + title + '</div>';
    pairs.forEach(function (p) { html += row(p[0], p[1]); });
    return html + '</div>';
  }

  function render() {
    var box = document.getElementById("blissMetricsBody");
    if (!box) return;
    var s = snapshot();
    var html = "";
    html += block("Firestore (هذا الجهاز)", [
      ["نداءات getDoc", s.firestore.getDoc],
      ["نداءات getDocs", s.firestore.getDocs],
      ["استعلامات عدّ", s.firestore.getCount],
      ["مستمعات مفتوحة", s.firestore.listeners],
      ["لقطات مستلمة", s.firestore.snapshots],
      ["مستندات مقروءة", s.firestore.docsRead],
      ["كتابات", s.firestore.writes]
    ]);
    html += block("طلبات البوابة (هذا الجهاز)", [
      ["الإجمالي", s.gateway.total],
      ["ردود 304", s.gateway.notModified]
    ]);
    html += block("Realtime (هذا الجهاز)", [
      ["اتصالات", s.realtime.connections],
      ["اشتراكات (phx_join)", s.realtime.subscriptions],
      ["رسائل", s.realtime.messages],
      ["إغلاقات", s.realtime.closes],
      ["إعادة اتصال (تقديري)", s.realtime.reconnects]
    ]);
    html += block("كاش الجهاز", [
      ["إعدادات من القرص", s.deviceCache.prefsDisk],
      ["إعدادات من الذاكرة", s.deviceCache.prefsMemory],
      ["إعدادات من السيرفر", s.deviceCache.prefsServer]
    ]);
    if (_workerMetrics) {
      var w = _workerMetrics;
      html += block("Worker (آخر قراءة)", [
        ["طلبات", w.requests ? w.requests.total : 0],
        ["نداءات Supabase", w.supabase ? w.supabase.calls : 0],
        ["صفوف Supabase", w.supabase ? w.supabase.rows : 0],
        ["قراءات KV", w.kv ? w.kv.reads : 0],
        ["كتابات KV", w.kv ? w.kv.writes : 0],
        ["كاش hit", w.cache ? w.cache.hit : 0],
        ["كاش miss", w.cache ? w.cache.miss : 0],
        ["كاش 304", w.cache ? w.cache.notModified : 0]
      ]);
      html += '<div style="opacity:.6;font-size:12px">نطاق: ' + (w.scope || "?") +
        ' — لكل نسخة تنفيذ، مش عالمي، ومش محفوظ.</div>';
    } else {
      html += '<div style="opacity:.6;font-size:12px">أرقام الـ Worker تظهر بعد الضغط على "تحديث من الخادم".</div>';
    }
    box.innerHTML = html;
  }

  async function refreshWorker() {
    try {
      var user = window.currentUser;
      if (!user || typeof user.getIdToken !== "function") return;
      var token = await user.getIdToken();
      var r = await fetch("https://" + GW_HOST + "/v1/health", {
        headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: AbortSignal.timeout(8000)
      });
      var j = await r.json();
      if (j && j.data && j.data.metrics) _workerMetrics = j.data.metrics;
      render();
    } catch (_) { render(); }
  }

  function mount() {
    try {
      var page = document.getElementById("page-owner");
      if (!page || document.getElementById("blissMetricsCard")) return;
      var card = document.createElement("div");
      card.id = "blissMetricsCard";
      card.className = "card";
      card.style.cssText = "margin:16px 0;padding:14px";
      card.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px">' +
        '<div style="font-weight:800">القياس — خط الأساس</div>' +
        '<div style="display:flex;gap:8px">' +
        '<button class="btn" id="blissMetricsRefresh" type="button">تحديث</button>' +
        '<button class="btn" id="blissMetricsServer" type="button">تحديث من الخادم</button>' +
        '</div></div>' +
        '<div style="opacity:.65;font-size:12px;margin-bottom:8px">ستة أبعاد منفصلة. مفيش مجموع واحد ومفيش نسبة توفير. أرقام الجهاز تخص هذه الجلسة، وأرقام الـ Worker لكل نسخة تنفيذ.</div>' +
        '<div id="blissMetricsBody"></div>';
      page.appendChild(card);
      document.getElementById("blissMetricsRefresh").addEventListener("click", render);
      document.getElementById("blissMetricsServer").addEventListener("click", function () { refreshWorker(); });
      render();
    } catch (_) {}
  }

  window.__blissMetrics = { snapshot: snapshot, render: render, refreshWorker: refreshWorker, mount: mount };

  try {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
    else mount();
  } catch (_) {}
})();
