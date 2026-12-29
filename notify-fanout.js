/* ══════════════════════════════════════════
   notify-fanout.js — نداء توزيع إشعار كارت واحد (حدث واحد عند الحفظ)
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
})();
