/* ══════════════════════════════════════════
   MENTION RENDER — عرض المنشن @الاسم في الشات العام والغرف
   ▸ الاسم يظهر أزرق وقابل للضغط، والضغط يفتح بروفايل صاحبه (openProfileViewModal الموجودة)
   ▸ ملف مستقل: لا يلمس chat-core ولا sendMessage ولا mention.js ولا الإشعارات
   ▸ صفر قراءات Firestore وصفر listeners: الأسماء من window._userCache فقط (محمّلة أصلًا)
   ▸ لا يكتب شيئًا في الرسائل: يحوّل النص المعروض فقط (عقدة نص واحدة داخل .bubble-text)
   ▸ الاسم لازم يطابق اسم مستخدم واحد بالظبط؛ لو أكتر من مستخدم بنفس الاسم أو الاسم غير معروف يفضل نص عادي
══════════════════════════════════════════ */
(function (root) {
  "use strict";

  var MAX_WORDS = 5;
  var WORD_CH = /[\p{L}\p{N}\p{M}_\u200c\u0640]/u;

  /* توحيد الاسم للمقارنة فقط (لا يغيّر المعروض): حروف صغيرة، مسافات مفردة، بلا تشكيل/تطويل، ألف موحّدة */
  function norm(s) {
    return String(s == null ? "" : s)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640\u200c]/g, "")
      .replace(/[\u0623\u0625\u0622]/g, "\u0627")
      .replace(/\s+/g, " ")
      .trim();
  }

  /* خريطة اسم موحّد → مجموعة uid من الكاش الجاهز (قراءة فقط) */
  function buildIndex(cache) {
    var idx = Object.create(null);
    if (!cache) return idx;
    Object.keys(cache).forEach(function (uid) {
      var e = cache[uid], d = e && (e.data || e);
      var n = d && typeof d.name === "string" ? norm(d.name) : "";
      if (!n || n.length > 80) return;
      (idx[n] || (idx[n] = [])).push(uid);
    });
    return idx;
  }

  /* يقسّم النص إلى أجزاء: {t:"text",v} و {t:"mention",v,uid}. لا يرمي أبدًا. */
  function segments(text, idx) {
    text = String(text == null ? "" : text);
    var out = [], last = 0, i = 0;
    while (i < text.length) {
      var at = text.indexOf("@", i);
      if (at === -1) break;
      i = at + 1;
      var prev = at > 0 ? text.charAt(at - 1) : "";
      if (prev && (WORD_CH.test(prev) || prev === "@" || prev === ".")) continue;   /* بريد/كلمة ملصوقة */
      var rest = text.slice(at + 1);
      var re = /\S+/g, m, words = [];
      while ((m = re.exec(rest)) && words.length < MAX_WORDS) words.push({ s: m.index, e: m.index + m[0].length, w: m[0] });
      var best = null;
      for (var k = words.length; k >= 1; k--) {
        var lastW = words[k - 1].w, core = 0;
        while (core < lastW.length && WORD_CH.test(lastW.charAt(core))) core++;
        if (core === 0) continue;
        var endIdx = words[k - 1].s + core;
        var cand = rest.slice(words[0].s, endIdx);
        if (words[0].s !== 0) break;   /* لازم الاسم يبدأ مباشرة بعد @ */
        var hit = idx[norm(cand)];
        if (hit && hit.length) { best = { n: hit.length, uid: hit[0], end: at + 1 + endIdx }; break; }
      }
      if (!best) continue;
      if (best.n !== 1) { i = best.end; continue; }   /* نفس الاسم لأكتر من مستخدم: بلا رابط (أأمن) */
      if (at > last) out.push({ t: "text", v: text.slice(last, at) });
      out.push({ t: "mention", v: text.slice(at, best.end), uid: best.uid });
      last = best.end; i = best.end;
    }
    if (!out.length) return null;
    if (last < text.length) out.push({ t: "text", v: text.slice(last) });
    return out;
  }

  var api = { norm: norm, buildIndex: buildIndex, segments: segments };
  root.__MentionRender = api;

  if (typeof document === "undefined") return;

  /* ── CSS (أزرق مقروء على أي لون فقاعة) ── */
  var st = document.createElement("style");
  st.textContent =
    ".mn-link{color:#4da3ff;font-weight:600;cursor:pointer;border-radius:4px;padding:0 2px;background:rgba(77,163,255,.12);text-decoration:none;-webkit-tap-highlight-color:transparent}" +
    ".mn-link:hover,.mn-link:focus-visible{text-decoration:underline;outline:none}" +
    ".bubble.me .mn-link{color:#1565c0;background:rgba(255,255,255,.88)}" +
    "html.theme-light .bubble.other .mn-link{color:#1565c0;background:rgba(21,101,192,.1)}";
  document.head.appendChild(st);

  var host = null, timer = null, obs = null;
  var dirty = new Set();   /* عناصر .bubble-text الجديدة/المتغيرة فقط: لا نمسح الشات كله مع كل تغيير */

  function chatOk() {
    var id = root._currentChatId;
    return id === "public" || (typeof id === "string" && id.indexOf("room:") === 0);
  }

  function decorate(el, idx) {
    var txt = el.textContent;
    if (txt.indexOf("@") === -1) { el._mnSig = txt; return true; }
    if (el._mnSig === txt) return true;
    if (el.children.length || el.childNodes.length !== 1 || el.firstChild.nodeType !== 3) { el._mnSig = txt; return true; }
    var segs = segments(txt, idx);
    if (!segs) return false;   /* ربما الاسم لسه مش في الكاش: نجرّب تاني بدون أي قراءة */
    var frag = document.createDocumentFragment();
    segs.forEach(function (s) {
      if (s.t === "text") frag.appendChild(document.createTextNode(s.v));
      else {
        var a = document.createElement("span");
        a.className = "mn-link"; a.setAttribute("role", "button"); a.tabIndex = 0;
        a.setAttribute("data-uid", s.uid); a.textContent = s.v;
        frag.appendChild(a);
      }
    });
    el.textContent = "";
    el.appendChild(frag);
    el._mnSig = txt;
    return true;
  }

  /* يعالج المجموعة المتسخة فقط. فهرس الأسماء يُبنى مرة لكل دفعة ولا يُبنى إلا لو فيها نص فيه @ */
  function scan() {
    timer = null;
    var batch = Array.from(dirty); dirty.clear();
    if (!host || !batch.length || !chatOk()) return;
    var idx = null, retry = false;
    for (var i = 0; i < batch.length; i++) {
      var el = batch[i];
      if (!el.isConnected) continue;
      var txt = el.textContent;
      if (el._mnSig === txt) continue;
      if (txt.indexOf("@") === -1) { el._mnSig = txt; continue; }
      try {
        if (!idx) idx = buildIndex(root._userCache);
        if (!decorate(el, idx)) {
          el._mnTry = (el._mnTry || 0) + 1;
          if (el._mnTry > 3) el._mnSig = txt; else { dirty.add(el); retry = true; }
        }
      } catch (e) { el._mnSig = txt; }
    }
    if (retry) timer = setTimeout(scan, 2500);
  }

  function schedule() { if (!timer) timer = setTimeout(scan, 120); }

  /* deep=false: أقرب .bubble-text فقط (للهدف). deep=true: للعقدة المضافة نفسها: أقرب .bubble-text أو اللي جواها. لا بحث في حاوية الشات أبدًا */
  function mark(node, deep) {
    if (!node || node.nodeType == null) return;
    var el = node.nodeType === 1 ? node : node.parentElement;
    if (!el || !el.closest) return;
    var b = el.closest(".bubble-text");
    if (b) { dirty.add(b); return; }
    if (deep && el.querySelectorAll) { var l = el.querySelectorAll(".bubble-text"); for (var i = 0; i < l.length; i++) dirty.add(l[i]); }
  }

  function onMutations(recs) {
    for (var i = 0; i < recs.length; i++) {
      var r = recs[i];
      if (r.type === "characterData") { mark(r.target, false); continue; }
      mark(r.target, false);
      for (var j = 0; j < r.addedNodes.length; j++) mark(r.addedNodes[j], true);
    }
    if (dirty.size) schedule();
  }

  function open(uid) {
    if (!uid || typeof root.openProfileViewModal !== "function") return;
    root.openProfileViewModal(uid);
  }

  function init() {
    host = document.getElementById("chatMessages");
    if (!host) { setTimeout(init, 400); return; }
    obs = new MutationObserver(onMutations);
    obs.observe(host, { childList: true, subtree: true, characterData: true });
    host.addEventListener("click", function (e) {
      var a = e.target && e.target.closest ? e.target.closest(".mn-link") : null;
      if (!a) return;
      var sel = root.getSelection ? root.getSelection() : null;
      if (sel && !sel.isCollapsed && String(sel).length) return;   /* المستخدم بيحدّد/ينسخ نص: لا نفتح البروفايل */
      e.preventDefault(); e.stopPropagation();
      open(a.getAttribute("data-uid"));
    }, true);
    host.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var a = e.target && e.target.closest ? e.target.closest(".mn-link") : null;
      if (!a) return;
      e.preventDefault(); open(a.getAttribute("data-uid"));
    }, true);
    mark(host, true); if (dirty.size) schedule();   /* معالجة أولية واحدة للرسائل الموجودة */
  }
  init();
})(typeof window !== "undefined" ? window : globalThis);
