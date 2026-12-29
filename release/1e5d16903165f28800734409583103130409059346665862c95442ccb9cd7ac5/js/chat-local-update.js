/* ══════════════════════════════════════════════════════════════
   CHAT — LOCAL MESSAGE UPDATE AFTER A USER ACTION
   ▸ بعد إلغاء مستمعات الرسائل القديمة، أي إجراء من المستخدم على رسالة
     (تفاعل، تصويت، تعديل، حذف) يُحدَّث به المخزَّن والشاشة من بيانات
     الجهاز نفسها: صفر قراءات من السيرفر.
   ▸ الوحدة نقيّة: لا تستورد فايربيز ولا تفتح أي اتصال. المسار الوحيد
     لمسّ المخزَّن هو window._chatLocalStore الذي يسجّله chat-listener.js
     (get: قراءة رسالة محمّلة، apply: دمج الحقول + إعادة رسم + كاش الجهاز).
   ▸ كل الحساب هنا يطابق ما يُكتب في فايربيز بالحرف: arrayUnion/arrayRemove
     تعني «أزل المستخدم من كل الإيموجيات ثم أضفه للهدف»، فلا يختلف ما
     يُعرض عن المستند الحقيقي عند أول تحديث من السيرفر.
   ══════════════════════════════════════════════════════════════ */

const _hook = () => (typeof window !== "undefined" ? window._chatLocalStore : null);

/* طابور لكل رسالة: إجراءان سريعان على نفس الرسالة (ضغطتان متتاليتان، تفاعل ثم
   تصويت) ما بيتنفذوش مع بعض. التاني بيستنى الأول يخلص (بما فيه تطبيقه المحلي)،
   فيقرأ الحالة بعد التحديث ويحسب دلتاه صح. من غير الطابور، الاتنين بيقروا نفس
   الحالة القديمة ويبعتوا arrayUnion مرتين: السيرفر بيحتفظ بالتفاعل والجهاز
   بيعرضه ملغي (أو العكس في التصويت: صوت في خيارين).
   ملاحظة مقصودة: الطابور بيحل التداخل على نفس الجهاز. جهازين مختلفين لسه
   ممكن يبعتوا دلتين من نسختين قديمتين — ده مقبول صراحةً مقابل صفر قراءات،
   والنتيجة بتتصحح عند أول قراءة للرسالة. */
const _chains = new Map();
export function runChatAction(key, fn) {
  const prev = _chains.get(key) || Promise.resolve();
  const next = prev.then(fn, fn);            // الفشل ما بيوقفش اللي بعده
  const settled = next.then(() => {}, () => {});
  _chains.set(key, settled);
  // الطابور بيتشال لما يفضى: مفيش مفتاح لكل رسالة بيفضل في الذاكرة
  settled.then(() => { if (_chains.get(key) === settled) _chains.delete(key); });
  return next;
}

/* بيانات الرسالة كما هي على الجهاز، أو null إن لم تكن محمّلة */
export function localMessageData(docId) {
  const h = _hook();
  const d = h && typeof h.get === "function" ? h.get(docId) : null;
  return d && typeof d.data === "function" ? d.data() : null;
}

function _apply(docId, patch, chatId) {
  const h = _hook();
  if (!h || typeof h.apply !== "function") return false;
  const cid = chatId || (typeof window !== "undefined" ? window._currentChatId : null);
  return h.apply(docId, patch, cid) === true;
}

/* ── تفاعل: نفس دلالة toggleReaction في poll.js ──
   المستخدم تفاعل بنفس الإيموجي ⇒ إزالة (إلغاء)، وإلا إزالة من كل إيموجي
   آخر ثم إضافة للهدف. المصفوفة الفارغة تبقى كما يتركها arrayRemove. */
export function reactionsAfterToggle(existing, emoji, uid) {
  const src = existing && typeof existing === "object" ? existing : {};
  const out = {};
  for (const key of Object.keys(src)) {
    const voters = src[key];
    out[key] = Array.isArray(voters) ? voters.filter(u => u !== uid) : voters;
  }
  const had = Array.isArray(src[emoji]) && src[emoji].includes(uid);
  if (!had) out[emoji] = [...(out[emoji] || []), uid];
  return out;
}

/* ── تصويت: نفس دلالة castPollVote ──
   صوت واحد لكل مستخدم: يُزال من كل الخيارات ثم يُضاف للخيار المطلوب. */
export function votesAfterVote(votes, optionIndex, uid) {
  const src = votes && typeof votes === "object" ? votes : {};
  const out = {};
  for (const key of Object.keys(src)) {
    const voters = src[key];
    out[key] = Array.isArray(voters) ? voters.filter(u => u !== uid) : voters;
  }
  const k = String(optionIndex);
  out[k] = [...(out[k] || []), uid];
  return out;
}

/* رجوع إجراء واحد لما السيرفر يرفض كتابته: بيمسح التغيير فقط لو الحالة المحلية
   لسه هي نفس اللي الإجراء ده كتبها. لو إجراء أحدث عدّل نفس الحقول، ما بنلمسهاش —
   فالتراجع عن كتابة قديمة ما بيمسحش نتيجة اللي جاء بعدها. */
export function revertLocalIfUnchanged(docId, expected, previous, chatId) {
  const data = localMessageData(docId);
  if (!data) return false;
  for (const k of Object.keys(expected))
    if (JSON.stringify(data[k]) !== JSON.stringify(expected[k])) return false;
  return _apply(docId, previous, chatId);
}

export function applyReactionLocal(docId, emoji, uid, chatId) {
  const data = localMessageData(docId);
  if (!data) return false;
  return _apply(docId, { reactions: reactionsAfterToggle(data.reactions, emoji, uid) }, chatId);
}

export function applyVoteLocal(docId, optionIndex, uid, chatId) {
  const data = localMessageData(docId);
  if (!data || !data.poll) return false;
  const poll = { ...data.poll, votes: votesAfterVote(data.poll.votes, optionIndex, uid) };
  return _apply(docId, { poll }, chatId);
}

export function applyEditLocal(docId, text, chatId) {
  const data = localMessageData(docId);
  if (!data || data.deleted) return false;
  return _apply(docId, { text, edited: true }, chatId);
}

export function applyDeleteLocal(docId, uid, role, chatId) {
  const data = localMessageData(docId);
  if (!data) return false;
  return _apply(docId, { deleted: true, deletedBy: uid || "", deletedByRole: role || "" }, chatId);
}

/* نقطة دخول واحدة للوحدات القديمة (js/app/*) التي لا تستورد هذه الوحدة */
if (typeof window !== "undefined") {
  window._chatLocalAfterAction = {
    reaction: applyReactionLocal,
    vote: applyVoteLocal,
    edit: applyEditLocal,
    delete: applyDeleteLocal,
  };
}
