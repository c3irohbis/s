/* ══════════════════════════════════════════
   notify-fanout.js — مساعدات كلاينت مشتركة:
   (أ) توزيع إشعار كارت واحد (حدث واحد عند الحفظ)
   (ب) حقل وقت بسيط (ساعة/دقيقة) بدل <input type="time"> — أضمن على أندرويد
   مشترك بين الكروت اللي بتتكتب من الكلاينت (instructions / lostfound / grades).
   القواعد:
   - بينادى بعد نجاح الحفظ بس (المُنادى مسؤول إنه يحطه في مسار النجاح).
   - البوابة هي اللي بتستبعد المُرسل نفسه (u.uid <> p_sender) — مش الكلاينت.
   - مفيش أي polling: نداء واحد، ومفيش إعادة محاولة.
   - فشل النداء ما بيكسرش الحفظ أبدًا (كل حاجة جوه try).
   ══════════════════════════════════════════ */
(function () {
  "use strict";
  if (window.notifyFanout) return;

  var ROOT = "https://bliss-gateway.cairohbis.workers.dev/v1/notifications/fanout";

  function _world(w) {
    if (typeof w === "string" && w) return w;
    try {
      if (typeof window.activeWorldContext === "function") return window.activeWorldContext() || null;
    } catch (_) {}
    return null;
  }

  window.notifyFanout = async function (o) {
    try {
      if (!o || !o.card || !o.itemId) return false;
      var user = window.currentUser;
      if (!user || typeof user.getIdToken !== "function") return false;
      var uid = user.uid;
      var token = await user.getIdToken();
      if (window.currentUser && window.currentUser.uid !== uid) return false;

      var body = {
        card: String(o.card),
        itemId: String(o.itemId),
        title: String(o.title || "").slice(0, 200),
        body: String(o.body || "").slice(0, 300)
      };
      var world = _world(o.world);
      if (world) body.world = world;
      if (Array.isArray(o.recipients) && o.recipients.length) {
        body.recipients = o.recipients.map(String).filter(Boolean).slice(0, 500);
      }

      var r = await fetch(ROOT, {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.timeout(10000),
        headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      return r.ok;
    } catch (_) {
      return false;
    }
  };

  /* ── حقل وقت بسيط: قائمتين (ساعة/دقيقة) — لمس فقط، بدون منتقي native ──
     القيمة المخزنة تفضل HH:MM زي الأصل. */
  var _H = [], _M = [], _i;
  for (_i = 0; _i < 24; _i++) _H.push(("0" + _i).slice(-2));
  for (_i = 0; _i < 60; _i++) _M.push(("0" + _i).slice(-2));

  function _opts(arr, sel) {
    var s = '<option value=""' + (sel === "" ? " selected" : "") + ">--</option>";
    for (var i = 0; i < arr.length; i++) {
      var x = arr[i];
      s += '<option value="' + x + '"' + (sel === x ? " selected" : "") + ">" + x + "</option>";
    }
    return s;
  }

  /* id: معرّف الحقل | value: HH:MM أو "" | cls: كلاس الحقل الموجود في الموقع | onchange: كود JS بيتنادى بعد الاختيار */
  window.timeSelectHTML = function (id, value, cls, onchange) {
    var v = String(value || "").trim();
    var m = /^(\d{1,2}):(\d{2})$/.exec(v);
    var h = m ? ("0" + m[1]).slice(-2) : "";
    var mi = m ? m[2] : "";
    var c = cls || "ss-select";
    var oc = onchange ? ' onchange="' + onchange + '"' : "";
    return '<div class="bis-time2" data-time2="' + id + '" style="display:flex;align-items:center;gap:6px">' +
      '<select class="' + c + '" data-part="h" aria-label="الساعة" style="flex:1;min-width:0;text-align:center"' + oc + ">" + _opts(_H, h) + "</select>" +
      '<span style="opacity:.6">:</span>' +
      '<select class="' + c + '" data-part="m" aria-label="الدقيقة" style="flex:1;min-width:0;text-align:center"' + oc + ">" + _opts(_M, mi) + "</select>" +
      "</div>";
  };

  window.timeSelectRead = function (id) {
    var w = document.querySelector('[data-time2="' + id + '"]');
    if (!w) return "";
    var hs = w.querySelector('[data-part="h"]'), ms = w.querySelector('[data-part="m"]');
    if (!hs || !ms) return "";
    if (!hs.value) return "";
    if (!ms.value) ms.value = "00";
    return hs.value + ":" + ms.value;
  };
})();
