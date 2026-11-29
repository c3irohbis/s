import { collection, doc, documentId, getDocs, limit, onSnapshot, orderBy, query,
         startAfter, startAt, Timestamp, updateDoc, where, writeBatch }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { openChatCache } from "./chat-cache.js";

const PAGE_SIZE = 40;
/* الشات العام المحلي-أولًا (كاش الجهاز): البذرة 20 مرة واحدة لكل جهاز،
   وصفحات السكرول 10 تُدفع مرة واحدة ثم تُعرض من الكاش بصفر قراءات */
const PUBLIC_SEED = 20;
const PUBLIC_OLD_PAGE = 10;
const PUBLIC_RENDER = 60;
const PUBLIC_CATCHUP_PAGE = 50; // صفحات اللحاق بعد غياب: محدودة دائمًا، لا انفجار قراءات
let _oldestDoc = null;
let _allLoaded = false;
let _loadingMore = false;
let _activeChatId = null;
let _chatGeneration = 0;
let _messageStore = new Map();
let _pendingTimes = new Map();
let _renderDate = null, _renderSender = null;
let _historyObserver = null;
/* كاش الشات معطَّل لهذه الجلسة بعد فشل قراءة أو كتابة فعلي (القاعدة فُتحت ثم
   خانت). لا يُضبط عند غياب IndexedDB أصلًا (وضع خاص) — ذلك مسار بلا كاش قائم. */
let _chatCacheDown = false;
const _historyStops = new Map();
const _historyRows = new Map();
window._chatLiveIds = new Set();
const _chatIsVisible = () => !document.hidden &&
  !!document.getElementById("page-chat")?.classList.contains("active");
const _stamp = d => {
  const stamp=d.data().createdAt?.toMillis?.() ?? d.data().createdAt?.getTime?.();
  // toMillis الحقيقي كسرّي: Math.floor حتى يتفق المخزَّن والمستعاد والحيّ،
  // والترتيب الدقيق داخل المللي يحسمه _compareDocs بالنانوثانية
  if(stamp != null) return Math.floor(stamp);
  if(!_pendingTimes.has(d.id)) _pendingTimes.set(d.id,Date.now());
  return _pendingTimes.get(d.id);
};
const _nanos = c => typeof c?.nanoseconds === "number" ? c.nanoseconds :
  (((c?.toMillis?.() ?? c?.getTime?.() ?? 0) % 1000) * 1e6);
/* نفس ترتيب فايربيز: الطابع بكامل دقته (مللي ثم نانو) ثم المعرّف — رسائل
   تتشارك المللي وتختلف في النانو لا تختلط ولا يعلق عندها أي مؤشر */
const _compareDocs = (a,b) => _stamp(a)-_stamp(b) ||
  (_nanos(a.data().createdAt)-_nanos(b.data().createdAt)) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
/* تأكيد السيرفر لرسالتي المعلّقة يغيّر طابعها (وقت العميل ← وقت السيرفر): لا
   نعيد رسم القائمة كلها إلا إذا تغيّر ترتيبها فعلًا بين الرسائل المجاورة، وإلا
   تحديث مكانها (لا وميض ولا قفزة سكرول) */
const _moved = (oldD,newD) => {
  if (_compareDocs(oldD,newD)===0) return false;
  // المعلّقة تُلحق في آخر القائمة فعليًا (لا بوقت عميلها): موضعها القديم = النهاية،
  // فتتحرك فقط إذا وُجدت رسالة مؤكدة أحدث من طابع السيرفر الجديد. المعلّقات الأخرى
  // تُلحق بعدها أيضًا فلا تُحسب.
  if (oldD.data().createdAt == null) {
    for (const x of _messageStore.values())
      if (x.id!==newD.id && x.data().createdAt!=null && _compareDocs(x,newD)>0) return true;
    return false;
  }
  for (const x of _messageStore.values()) {
    if (x.id===newD.id) continue;
    const a=_compareDocs(x,oldD), b=_compareDocs(x,newD);
    if ((a>0&&b<0)||(a<0&&b>0)) return true;
  }
  return false;
};
/* مؤشر من الطابع الأصلي (ثوانٍ + نانوثانية) — Timestamp.fromMillis يفقد
   النانو، فيُعيد startAfter صفحات محمّلة أو يعلق عند >50 رسالة في مللي واحد */
const _cursorTs = c => (typeof c?.seconds === "number" && typeof c?.nanoseconds === "number")
  ? new Timestamp(c.seconds, c.nanoseconds)
  : Timestamp.fromMillis(c?.toMillis?.() ?? c?.getTime?.() ?? 0);
const _isCurrent = (chatId, generation) => generation === _chatGeneration &&
  chatId === _activeChatId && _chatIsVisible();

function _drawMessages(chatId, initial = false) {
  const container = document.getElementById("chatMessages");
  const nearBottom = initial || container.scrollHeight-container.scrollTop-container.clientHeight < 100;
  // Preserve the first visible message, including when images or older pages
  // change the layout. Do not mistake live-window eviction for message deletion.
  const top = container.getBoundingClientRect().top;
  const anchor = [...container.querySelectorAll('[id^="msg-"]')].find(el => el.getBoundingClientRect().bottom > top);
  const anchorId = anchor?.id;
  const anchorTop = anchor?.getBoundingClientRect().top;
  window._cleanupPollListeners?.();
  container.innerHTML = "";
  _renderDate = null; _renderSender = null;
  const docs = [..._messageStore.values()].sort(_compareDocs);
  /* بطاقة سجل المكالمات: دمج فقاعات أحداث المكالمات وسط الرسائل مرتبة بالوقت.
     المصدر كاش js/call-history.js المحلي فقط (مزود اختياري — غيابه لا يغيّر
     أي سلوك قائم)، ولا يحدث أي طلب شبكة من هذا الملف. */
  let _callEvents = [];
  try {
    if (typeof window._chatCallEvents === "function" && window.currentUser?.uid &&
        typeof chatId === "string" && chatId !== "public" && !chatId.startsWith("room:")) {
      _callEvents = window._chatCallEvents([window.currentUser.uid, chatId].sort().join("_")) || [];
    }
  } catch(e) { _callEvents = []; }
  if (!docs.length && !_callEvents.length) container.innerHTML = '<div class="empty-state" style="margin:auto;">لا توجد رسائل بعد</div>';
  if (!_allLoaded) _insertLoadMoreBtn(container, chatId);
  let _ce = 0;
  docs.forEach(d => {
    while (_ce < _callEvents.length && _callEvents[_ce].ts <= _stamp(d)) container.appendChild(_callEvents[_ce++].el);
    _appendStoredMessage(container,d);
  });
  while (_ce < _callEvents.length) container.appendChild(_callEvents[_ce++].el);
  const behavior = container.style.scrollBehavior;
  container.style.scrollBehavior = "auto";
  if (nearBottom) container.scrollTop = container.scrollHeight;
  else if (anchorId) {
    const next = document.getElementById(anchorId);
    if (next) container.scrollTop += next.getBoundingClientRect().top-anchorTop;
  }
  container.style.scrollBehavior = behavior;
  _syncVisibleHistory(chatId);
}

function _appendStoredMessage(container,d) {
  appendChatMsg(container,d.id,d.data(),_renderDate,v=>_renderDate=v,_renderSender,v=>_renderSender=v);
}

function _refreshLoadedMessage(d) {
  const data=d.data(), row=document.getElementById('msg-'+d.id);
  if(!row) return;
  if(data.deleted) {
    const bubble=row.querySelector('.bubble-text, .bubble-image, .poll-card');
    if(bubble) {bubble.className='bubble-text';bubble.textContent='🗑 تم حذف هذه الرسالة';}
    return;
  }
  _refreshMsgTick(d.id,data);
  if(data.edited && !data.image && !data.audio && !data.pdf && !data.file) {
    const text=row.querySelector('.bubble-text');
    if(text) text.textContent=data.text || '';
    const meta=row.querySelector('.bubble-time-in');
    if(meta && !meta.querySelector('.edited-label')) {
      const label=document.createElement('span');label.className='edited-label';
      label.textContent='تم التعديل';meta.appendChild(label);
    }
  }
  if(typeof _updateReactionChips==='function') _updateReactionChips(row,d.id,data.reactions || {});
  if(data.poll) window._refreshPollCard?.(d.id,data.poll);
  if(typeof _ctxDocId!=='undefined' && _ctxDocId===d.id && typeof _ctxData!=='undefined') {
    _ctxData={..._ctxData,...data};
    document.querySelectorAll('#ctxReactionBar .reaction-btn').forEach(btn=>{
      btn.classList.toggle('my-pick',(data.reactions?.[btn.dataset.emoji] || []).includes(currentUser?.uid));
    });
  }
}

// Only older messages actually on screen need document listeners. The latest
// forty, including their polls/reactions, are already covered by the head.
function _syncVisibleHistory(chatId) {
  if (chatId === "public") {
    // الشات العام المحلي-أولًا: لا مستمعات منفصلة على الرسائل القديمة —
    // التحديثات تصل عبر مستمع الذيل داخل النافذة الحية، والباقي من الكاش.
    for (const [id,row] of _historyRows) {
      _historyObserver?.unobserve(row);
      _historyStops.get(id)?.();
    }
    _historyRows.clear();_historyStops.clear();
    return;
  }
  if(!_historyObserver || !_chatIsVisible()) return;
  const live=window._chatLiveIds;
  for(const [id,row] of _historyRows) {
    if(live.has(id) || !row.isConnected) {
      _historyObserver.unobserve(row);_historyRows.delete(id);
      _historyStops.get(id)?.();_historyStops.delete(id);
    }
  }
  for(const id of _messageStore.keys()) {
    if(live.has(id) || _historyRows.has(id)) continue;
    const row=document.getElementById('msg-'+id);
    if(row) {_historyRows.set(id,row);_historyObserver.observe(row);}
  }
}

async function startChatListener(chatId) {
  if (!_chatIsVisible()) return;
  window._stopChatListener();
  const generation = _chatGeneration;
  _activeChatId = chatId;
  window._chatOwnsMessageUpdates = true;
  if(typeof IntersectionObserver!=='undefined') _historyObserver=new IntersectionObserver(entries=>{
    if(!_isCurrent(chatId,generation)) return;
    for(const entry of entries) {
      const id=entry.target.id.slice(4);
      if(_historyRows.get(id)!==entry.target) continue;
      if(!entry.isIntersecting || window._chatLiveIds.has(id)) {
        _historyStops.get(id)?.();_historyStops.delete(id);continue;
      }
      if(_historyStops.has(id)) continue;
      const stop=onSnapshot(doc(db,chatColPath(chatId),id),snap=>{
        if(!_isCurrent(chatId,generation)) return;
        if(snap.exists()) {_messageStore.set(id,snap);_refreshLoadedMessage(snap);}
        else {_messageStore.delete(id);document.getElementById('msg-'+id)?.remove();}
      },err=>console.warn('visible history:',err.code));
      _historyStops.set(id,stop);
    }
  },{root:document.getElementById('chatMessages')});
  _messageStore = new Map();
  _pendingTimes = new Map();
  _oldestDoc = null; _allLoaded = false; _loadingMore = false;
  const container = document.getElementById("chatMessages");
  updateChatBannedState();
  container.innerHTML = window._buildMsgSkeletons?.(10) || '<div class="spinner"></div>';
  const worldId = chatId === "public" ? window.activeWorldContext?.() : null;
  if (chatId === "public" && (!worldId || !window.isValidWorldId?.(worldId))) {
    container.innerHTML = '<div class="empty-state">لا يوجد عالم نشط حاليًا</div>';
    _allLoaded = true;
    return;
  }
  const isPrivate = chatId !== "public" && !chatId.startsWith("room:");
  if (chatId === "public") {
    _startPublicChat(chatId, worldId, generation).catch(e=>console.error("public chat:",e));
    container.onscroll = () => {
      if(container.scrollTop < 80 && !_loadingMore && !_allLoaded) _loadOlderMessages(chatId);
    };
    return;
  }
  const headQuery = query(collection(db,chatColPath(chatId)),
    ...(chatId === "public" ? [where("worldId","==",worldId)] : []),
    orderBy("createdAt","desc"),limit(PAGE_SIZE));
  let first = true;
  msgUnsub = onSnapshot(headQuery,snap=>{
    if (!_isCurrent(chatId,generation)) return;
    const previousIds = window._chatLiveIds;
    window._chatLiveIds = new Set(snap.docs.map(d=>d.id));
    // A disjoint head after a long offline period can hide a gap. Restart the
    // backward cursor at this head, rather than skipping the missing interval.
    const gap = !first && snap.size === PAGE_SIZE &&
      !snap.docs.some(d=>previousIds.has(d.id));
    if (first || gap) {
      _oldestDoc = snap.docs.at(-1) || null;
      _allLoaded = snap.size < PAGE_SIZE;
    }
    const oldest = snap.docs.at(-1);
    const previousNewest=[..._messageStore.values()].sort(_compareDocs).at(-1);
    const added=[];
    let redraw=first || gap;
    for (const change of snap.docChanges()) {
      if (change.type === "removed") {
        // Limited-query removals normally mean the window advanced. Only a
        // removal still inside its new bounds (or a non-full head) is deletion.
        if (snap.size < PAGE_SIZE || (oldest && _compareDocs(change.doc,oldest) >= 0))
          { _messageStore.delete(change.doc.id);redraw=true; }
      } else {
        if(!_messageStore.has(change.doc.id)) added.push(change.doc);
        else {
          if(_moved(_messageStore.get(change.doc.id),change.doc)) redraw=true;
          _refreshLoadedMessage(change.doc);
        }
        _messageStore.set(change.doc.id,change.doc);
      }
    }
    // A fresh snapshot may report all documents as added; ID-keyed storage
    // prevents duplicates on reconnect and while the history cursor overlaps.
    snap.docs.forEach(d=>_messageStore.set(d.id,d));
    if(added.some(d=>d.data().createdAt!=null && previousNewest && _compareDocs(d,previousNewest)<0)) redraw=true;
    if(redraw) _drawMessages(chatId,first);
    else {
      const nearBottom=container.scrollHeight-container.scrollTop-container.clientHeight<100;
      container.querySelector('.empty-state')?.remove();
      added.sort(_compareDocs).forEach(d=>_appendStoredMessage(container,d));
      if(nearBottom && added.length) container.scrollTop=container.scrollHeight;
      _syncVisibleHistory(chatId);
    }
    if (isPrivate && first) _markMessagesSeenAsync(chatId);
    else if (isPrivate) snap.docChanges().forEach(c=>{
      if(c.type === "added" && c.doc.data().uid !== currentUser.uid && !c.doc.data().seen)
        _markOneMsgSeen(chatId,c.doc.id);
    });
    first = false;
  },err=>{
    if (!_isCurrent(chatId,generation)) return;
    if (isPrivate && err.code === "permission-denied") {
      window._dmNeedsRelisten = chatId;
      _allLoaded = true;
      _drawMessages(chatId,true);
    } else {
      console.error("chat head:",err);
      container.innerHTML = '<div class="empty-state">تعذر تحميل الرسائل. أعد فتح المحادثة للمحاولة.</div>';
    }
  });
  container.onscroll = () => {
    if(container.scrollTop < 80 && !_loadingMore && !_allLoaded) _loadOlderMessages(chatId);
  };
}

function _insertLoadMoreBtn(container,chatId) {
  if(container.querySelector('.load-more-btn')) return;
  const btn=document.createElement('button');
  btn.className='load-more-btn';
  btn.textContent='تحميل رسائل أقدم';
  btn.onclick=()=>_loadOlderMessages(chatId);
  container.prepend(btn);
}

/* ══════════════════════════════════════════
   الشات العام المحلي-أولًا: عرض من كاش الجهاز ثم مستمع ذيل
   لما بعد آخر رسالة مخزنة فقط. لا بذرة إلا أول مرة على الجهاز.
══════════════════════════════════════════ */
async function _startPublicChat(chatId, worldId, generation) {
  const account = window.currentUser?.uid || "";
  const colPath = chatColPath(chatId);
  // تبديل الحساب أو العالم أثناء أي انتظار يُبطل كل ما بدأ بهذا السياق:
  // لا تخزين ولا رسم بنتيجة وصلت بعد التبديل.
  const same = () => _isCurrent(chatId, generation) &&
    (window.currentUser?.uid || "") === account &&
    window.activeWorldContext?.() === worldId;
  let cache = null, fromCache = false;
  if (account && !_chatCacheDown) {
    cache = await openChatCache();
    if (!same()) return; // تبديل أثناء فتح القاعدة: لا قراءة ولا رسم بهذا السياق
    if (cache) {
      let tail = null;
      try { tail = await cache.loadTail(account, worldId, PUBLIC_RENDER); }
      catch(e) {
        // قاعدة فُتحت ثم فشلت قراءتها: الكاش معطَّل للجلسة — لا يُقرأ ولا يُكتب
        // مجددًا، والشات يكمل بمسار بلا كاش (بذرة وصفحات من فايربيز كالمعتاد).
        if (same()) { _chatCacheDown = true; cache = null; }
        console.warn("chat cache read:", e);
      }
      if (!same()) return;
      if (tail && tail.length) { tail.forEach(d => _messageStore.set(d.id, d)); fromCache = true; }
    }
  }
  if (!_messageStore.size) {
    // أول فتح على هذا الجهاز: بذرة آخر 20 رسالة تُدفع مرة واحدة ثم تُخزَّن
    let snap;
    try {
      snap = await getDocs(query(collection(db,colPath),
        where("worldId","==",worldId), orderBy("createdAt","desc"),
        orderBy(documentId(),"desc"), limit(PUBLIC_SEED)));
    } catch(e) {
      if (!same()) return; // فشل متأخر بعد تبديل: لا رسالة خطأ في شاشة غير معنية
      console.error("public seed:",e);
      document.getElementById("chatMessages").innerHTML =
        '<div class="empty-state">تعذر تحميل الرسائل. أعد فتح المحادثة للمحاولة.</div>';
      return;
    }
    if (!same()) return;
    snap.docs.forEach(d=>_messageStore.set(d.id,d));
    if (cache && !_chatCacheDown && snap.docs.length)
      cache.saveDocs(account, worldId, snap.docs).catch(e=>{
        // فشلت الكتابة: تُعطَّل عمليات الكاش فقط — البذرة والصفحات والمستمع مستمرة
        if (same()) { _chatCacheDown = true; console.warn("chat cache seed:", e); } });
    _allLoaded = snap.size < PUBLIC_SEED;
    window._chatLiveIds = new Set(snap.docs.map(d=>d.id));
  }
  if (fromCache) _drawMessages(chatId, true); // أول رسم فوري من الكاش قبل رحلة فحص اللحاق
  // اللحاق بفجوة غياب طويلة: من آخر مخزَّن إلى قمة السيرفر بصفحات محدودة (50)
  // تصاعدية بالمؤشر المركّب، تُخزَّن أولًا بأول؛ صفحة غير مكتملة = بلوغ القمة.
  // بعدها يُوصَل المستمع الحي ببداية شاملة لمجموعة التعادل عند آخر نقطة، فيقع
  // ما بين آخر صفحة ووصل المستمع ضمن التسليم الأول ولا يُفقد شيء. لا لحاق بعد
  // بذرة طازجة (هي عند القمة أصلًا) ولا مع كاش معطَّل (البذرة كفت).
  if (fromCache) {
    for (;;) {
      const known = [..._messageStore.values()].sort(_compareDocs).at(-1);
      let page;
      try {
        page = await getDocs(query(collection(db,colPath),
          where("worldId","==",worldId), orderBy("createdAt","asc"),
          orderBy(documentId(),"asc"),
          startAfter(_cursorTs(known.data().createdAt), known.id), limit(PUBLIC_CATCHUP_PAGE)));
      } catch(e) {
        if (!same()) return; // فشل متأخر بعد تبديل: لا رسم ولا وصل مستمع
        console.error("public catch-up:", e);
        break; // المستمع الحي يكمل من آخر نقطة موثوقة
      }
      if (!same()) return;
      page.docs.forEach(d=>_messageStore.set(d.id,d));
      if (cache && !_chatCacheDown && page.docs.length) {
        // حفظ كل صفحة مُنتظَر: فشل متأخر بعد تبديل لا يعطّل كاش جلسة أخرى
        try { await cache.saveDocs(account, worldId, page.docs); }
        catch(e) { if (same()) { _chatCacheDown = true; console.warn("chat cache catch-up:", e); } }
        if (!same()) return;
      }
      if (page.size < PUBLIC_CATCHUP_PAGE) break;
    }
  }
  _drawMessages(chatId, true);
  // مؤشر الذيل مركّب (createdAt + معرّف)، بداية شاملة لمجموعة التعادل عند أحدث
  // رسالة معروفة من بيانات الشات الفعلية: كل ما التزم بعد لقطة البذرة — ولو
  // بنفس المللي ثانية — يقع ضمن التسليم الأول للمستمع، والتكرار يُزال بمفاتيح
  // المعرّفات. بدون أي رسالة (عالم فارغ) يُسمع التاريخ كاملًا وهو فارغ فعلًا.
  const newest = [..._messageStore.values()].sort(_compareDocs).at(-1);
  const newestC = newest?.data().createdAt;
  const hasTs = newestC != null &&
    (typeof newestC.toMillis === "function" || typeof newestC.seconds === "number");
  // startAt(ts) بقيمة واحدة مع orderBy(createdAt, documentId) = بداية شاملة لكل
  // مستندات هذا الطابع بأي معرّف (مجموعة التعادل كاملة). لا نمرّر "" كمعرّف:
  // SDK الحقيقي يرفض مؤشر documentId الفارغ (INVALID_ARGUMENT) عند بناء الاستعلام.
  const buildTailQuery = () => hasTs
    ? query(collection(db,colPath), where("worldId","==",worldId),
        orderBy("createdAt","asc"), orderBy(documentId(),"asc"),
        startAt(_cursorTs(newestC)))
    : query(collection(db,colPath), where("worldId","==",worldId),
        orderBy("createdAt","asc"), orderBy(documentId(),"asc"));
  // احتياطي محدود (بذرة واحدة) بنفس شكل استعلام الرأس الأصلي: يُستخدم فقط إن
  // فشل بناء الذيل أو سقط مستمعه، حتى لا يبقى الشات بلا تحديث حي ولا يُبتلع الخطأ.
  const buildHeadFallback = () => query(collection(db,colPath),
    where("worldId","==",worldId), orderBy("createdAt","desc"), limit(PUBLIC_SEED));
  // removed لا يحذف شيئًا محليًا في الذيل العام: لا يضمن فايربيز أن حمولة
  // removed تحمل النسخة الجديدة (قد تحمل القديمة داخل النافذة)، فأي تمييز بين
  // «حذف حقيقي» و«خرج من الاستعلام» من الحمولة غير موثوق. والتجاهل آمن
  // بالثوابت: createdAt و worldId ثابتان بعد الإرسال (serverTimestamp ولا
  // مسار في التطبيق يعدّلهما)، والحذف المعتاد soft (حقل deleted يصل modified
  // ويُحدَّث فورًا). الحذف الصريح خارج التطبيق (console/admin) يبقى ظاهرًا على
  // الجهاز حتى إخلاء سقف 2000 أو مسح بيانات المتصفح — ركود مقبول ومُبلَّغ عنه.
  const onTail = snap=>{
    if (!same()) return;
    window._chatLiveIds = new Set([...window._chatLiveIds, ...snap.docs.map(d=>d.id)]);
    const container = document.getElementById("chatMessages");
    const added = [];
    let redraw = false;
    for (const change of snap.docChanges()) {
      const d = change.doc;
      if (change.type === "removed") continue; // لا حذف محلي عند removed (الكتلة أعلاه)
      if (!_messageStore.has(d.id)) added.push(d);
      else {
        if(_moved(_messageStore.get(d.id),d)) redraw=true;
        _refreshLoadedMessage(d);
      }
      _messageStore.set(d.id,d);
    }
    const fresh = snap.docChanges().filter(c=>c.type!=="removed").map(c=>c.doc);
    if (cache && !_chatCacheDown && fresh.length)
      cache.saveDocs(account, worldId, fresh).catch(e=>{
        if (same()) { _chatCacheDown = true; console.warn("chat cache tail:", e); } });
    if (redraw) { _drawMessages(chatId); return; }
    if (added.length) {
      const nearBottom = container.scrollHeight-container.scrollTop-container.clientHeight<100;
      container.querySelector('.empty-state')?.remove();
      added.sort(_compareDocs).forEach(d=>_appendStoredMessage(container,d));
      if(nearBottom) container.scrollTop=container.scrollHeight;
    }
  };
  const showLiveFailure = () => {
    if (!same()) return;
    const box = document.getElementById("chatMessages");
    if (!_messageStore.size) box.innerHTML =
      '<div class="empty-state">تعذر تحميل الرسائل. أعد فتح المحادثة للمحاولة.</div>';
    else if (!box.querySelector(".chat-live-error")) {
      const n = document.createElement("div");
      n.className = "empty-state chat-live-error";
      n.textContent = "تعذر التحديث المباشر. أعد فتح المحادثة.";
      box.appendChild(n);
    }
  };
  // أي فشل في الذيل (بناء الاستعلام أو سقوط المستمع) يُسجَّل ظاهرًا ثم يُجرَّب
  // الاحتياطي المحدود مرة واحدة؛ فشله أيضًا = رسالة ظاهرة للمستخدم، لا ابتلاع.
  const attach = (build, label, onFail) => {
    try {
      msgUnsub = onSnapshot(build(), onTail, err=>{
        if (!_isCurrent(chatId,generation)) return;
        console.error(label+":",err); onFail();
      });
    } catch(e) {
      console.error(label+" (construction):",e);
      if (same()) onFail();
    }
  };
  attach(buildTailQuery, "public tail", () => {
    attach(buildHeadFallback, "public live fallback", showLiveFailure);
  });
}

/* السكرول لأعلى في الشات العام: من الكاش أولًا (صفر قراءات)، والناقص
   من فايربيز بصفحات 10 تُدفع مرة واحدة لكل جهاز. مؤشر مركّب (createdAt +
   معرّف) في الاتجاهين حتى لا تسقط رسائل متساوية الطابع عند حدود الصفحات. */
async function _loadOlderPublic(chatId, worldId, generation) {
  const container = document.getElementById('chatMessages');
  const btn = container.querySelector('.load-more-btn');
  const account = window.currentUser?.uid || "";
  const same = () => _isCurrent(chatId, generation) &&
    (window.currentUser?.uid || "") === account &&
    window.activeWorldContext?.() === worldId;
  // كاش معطَّل هذه الجلسة: يُتجاوز تمامًا وتُشترى الصفحات من فايربيز كمسار بلا كاش
  let oldest = [..._messageStore.values()].sort(_compareDocs)[0];
  if (!oldest) { _allLoaded = true; _drawMessages(chatId); return; }
  const cache = (account && !_chatCacheDown) ? await openChatCache() : null;
  if (!same()) return;
  let added = 0;
  if (cache) {
    const oc = oldest.data().createdAt;
    const oMs = Math.floor(oc?.toMillis?.() ?? oc?.getTime?.() ?? 0);
    let older = null;
    try { older = await cache.loadOlder(account, worldId, oMs, _nanos(oc), oldest.id, PUBLIC_OLD_PAGE); }
    catch(e) {
      // فشلت قراءة الصفحة: يُعطَّل الكاش للجلسة وتُشترى الصفحة من فايربيز
      if (same()) _chatCacheDown = true;
      console.warn("chat cache older:", e);
    }
    if (!same()) return;
    if (older) {
      older.forEach(d=>_messageStore.set(d.id,d));
      added = older.length;
    }
  }
  if (added < PUBLIC_OLD_PAGE) {
    // الحد بعد دمج الكاش: تبدأ صفحة فايربيز عند أقدم رسالة فعلية فلا تُعاد
    // قراءة ما جاء من الكاش
    oldest = [..._messageStore.values()].sort(_compareDocs)[0];
    try {
      const snap = await getDocs(query(collection(db,chatColPath(chatId)),
        where('worldId','==',worldId), orderBy('createdAt','desc'),
        orderBy(documentId(),'desc'),
        startAfter(_cursorTs(oldest.data().createdAt), oldest.id), limit(PUBLIC_OLD_PAGE - added)));
      if (!same()) return;
      snap.docs.forEach(d=>_messageStore.set(d.id,d));
      if (cache && !_chatCacheDown && snap.docs.length)
        cache.saveDocs(account, worldId, snap.docs).catch(e=>{
          if (same()) { _chatCacheDown = true; console.warn("chat cache older save:", e); } });
      if (snap.size < PUBLIC_OLD_PAGE - added) _allLoaded = true;
    } catch(e) {
      if (_isCurrent(chatId,generation)) {
        console.error('loadOlder public:',e);
        if(btn) {btn.disabled=false;btn.textContent='تعذر التحميل. اضغط للمحاولة';}
      }
      return;
    }
  }
  _drawMessages(chatId);
}

async function _loadOlderMessages(chatId) {
  const generation=_chatGeneration;
  if(!_isCurrent(chatId,generation) || _loadingMore || _allLoaded) return;
  if (chatId === 'public') {
    const worldId = window.activeWorldContext?.();
    if (!worldId || !window.isValidWorldId?.(worldId)) return;
    _loadingMore = true;
    try { await _loadOlderPublic(chatId, worldId, generation); }
    finally { if(generation===_chatGeneration) _loadingMore=false; }
    return;
  }
  if(!_oldestDoc) return;
  _loadingMore=true;
  const container=document.getElementById('chatMessages');
  const btn=container.querySelector('.load-more-btn');
  if(btn) {btn.disabled=true;btn.textContent='جاري التحميل...';}
  try {
    const worldId=chatId==='public'?window.activeWorldContext?.():null;
    if(chatId==='public' && (!worldId || !window.isValidWorldId?.(worldId))) return;
    const snap=await getDocs(query(collection(db,chatColPath(chatId)),
      ...(chatId==='public'?[where('worldId','==',worldId)]:[]),
      orderBy('createdAt','desc'),startAfter(_oldestDoc),limit(PAGE_SIZE)));
    if(!_isCurrent(chatId,generation)) return;
    snap.docs.forEach(d=>_messageStore.set(d.id,d));
    if(snap.size < PAGE_SIZE) _allLoaded=true;
    if(snap.docs.length) _oldestDoc=snap.docs.at(-1);
    _drawMessages(chatId);
  } catch(e) {
    if(_isCurrent(chatId,generation)) {
      console.error('loadOlder:',e);
      if(btn) {btn.disabled=false;btn.textContent='تعذر التحميل. اضغط للمحاولة';}
    }
  } finally {
    if(generation===_chatGeneration) _loadingMore=false;
  }
}
window.startChatListener=startChatListener;
/* ══════════════════════════════════════════
   SEEN / DELIVERED HELPERS
══════════════════════════════════════════ */
// تحديد جميع الرسائل غير المقروءة كـ "seen" (batch) عند فتح المحادثة
async function _markMessagesSeenAsync(otherUid) {
  if (!_chatIsVisible() || _activeChatId !== otherUid) return;
  const generation = _chatGeneration;
  // ✅ Privacy: إذا أوقف المستخدم إيصالات القراءة لا نُرسلها
  if (typeof _privPrefs !== "undefined" && _privPrefs.readReceipts === false) return;
  try {
    const roomId = privateChatId(otherUid);
    // Read/commit only incoming unseen messages, fifty at a time. Continue
    // deliberately through the backlog while this chat remains visible.
    while (_isCurrent(otherUid,generation)) {
      if (typeof _privPrefs !== "undefined" && _privPrefs.readReceipts === false) return;
      const snap = await getDocs(query(
        collection(db, `privateChats/${roomId}/messages`),
        where("uid", "==", otherUid), where("seen", "==", false), limit(50)
      ));
      if (snap.empty || !_isCurrent(otherUid,generation)) return;
      const batch = writeBatch(db);
      snap.forEach(d => batch.update(d.ref, { seen: true, delivered: true }));
      await batch.commit();
      if (snap.size < 50) return;
    }
  } catch(e) {
    // غير حرجة — تجاهل أخطاء الـ index أو الـ permission
    if (e.code !== "permission-denied") console.warn("markSeen:", e.code);
  }
}

// Mark a single newly-arrived message as seen
async function _markOneMsgSeen(otherUid, msgId) {
  if (!_chatIsVisible() || _activeChatId !== otherUid) return;
  // ✅ Privacy: إذا أوقف المستخدم إيصالات القراءة لا نُرسلها
  if (typeof _privPrefs !== "undefined" && _privPrefs.readReceipts === false) return;
  try {
    const roomId = privateChatId(otherUid);
    await updateDoc(
      doc(db, `privateChats/${roomId}/messages`, msgId),
      { delivered: true, seen: true }
    );
  } catch(e) { /* non-critical */ }
}

// Refresh the ✓✓ tick on an already-rendered message bubble
function _refreshMsgTick(msgId, data) {
  const row = document.getElementById(`msg-${msgId}`);
  if (!row) return;
  const tickEl = row.querySelector(".bubble-status");
  if (!tickEl) return;
  const _checkSvg2 = `<svg width="14" height="10" viewBox="0 0 16 10" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1 5l3 3 5-7"/><path d="M6 5l3 3 6-7"/></svg>`;
  const _checkSvg1 = `<svg width="12" height="10" viewBox="0 0 16 10" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1 5l3 3 8-9"/></svg>`;
  if (data.seen)           { tickEl.innerHTML = _checkSvg2; tickEl.classList.add("seen"); }
  else if (data.delivered) { tickEl.innerHTML = _checkSvg2; tickEl.classList.remove("seen"); }
  else                      { tickEl.innerHTML = _checkSvg1; tickEl.classList.remove("seen"); }
}


window._markMessagesSeenAsync = _markMessagesSeenAsync;
window._markOneMsgSeen = _markOneMsgSeen;
window._refreshMsgTick = _refreshMsgTick;
window._loadOlderMessages = _loadOlderMessages;
window._insertLoadMoreBtn = _insertLoadMoreBtn;
window._stopChatListener = () => {
  ++_chatGeneration;
  _activeChatId=null;
  if(msgUnsub) {try{msgUnsub();}catch(e){}msgUnsub=null;}
  window._chatLiveIds=new Set();
  window._chatOwnsMessageUpdates=false;
  _historyObserver?.disconnect();_historyObserver=null;
  _historyStops.forEach(stop=>stop());_historyStops.clear();_historyRows.clear();
  window._cleanupPollListeners?.();
  const container=document.getElementById('chatMessages');
  if(container) container.onscroll=null;
};
/* إعادة رسم المحادثة المفتوحة عند وصول أحداث سجل مكالمات جديدة للكاش */
window._chatRedraw = () => {
  try { if (_activeChatId && _chatIsVisible()) _drawMessages(_activeChatId); } catch(e) {}
};
window._resumeVisibleChat=()=>{
  if(_chatIsVisible() && !_activeChatId && window.currentUser?.uid)
    startChatListener(window._currentChatId);
};
document.addEventListener('visibilitychange',()=>{
  if(document.hidden) window._stopChatListener();
  else window._resumeVisibleChat();
});
