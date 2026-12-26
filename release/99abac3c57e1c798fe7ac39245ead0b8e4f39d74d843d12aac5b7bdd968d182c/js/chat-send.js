/* ══════════════════════════════════════════════════════════════
   CHAT SEND — sendChatMsg (النسخة الـ authoritative)
   ▸ منقولة حرفيًا من index.html (بدون أي تعديل منطقي)
   ▸ _isSending/_lastSendTime: لا يوجد bridge — المستخدم الوحيد التاني
     كان نسخة sendChatMsg القديمة الميتة (بدون أي استدعاء) في index.html
   ▸ _replyData: bridge قراءة-فقط (لا كتابة هنا) — Reply System نفسه
     لسه في index.html (setReply/cancelReply لم تُنقل)
   ══════════════════════════════════════════════════════════════ */

import { addDoc, collection, doc, serverTimestamp, updateDoc }
  from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

// ── sendChatMsg with reply support (single authoritative version) ──
window.sendChatMsg = async function() {
  if (!currentUser) return;
  if (_isChatBanned) { toast("أنت محظور من إرسال الرسائل","error"); return; }
  if (_isSending) return;
  const now = Date.now();
  if (now - _lastSendTime < SPAM_INTERVAL_MS) { toast("انتظر قليلاً","warn"); return; }
  const input = document.getElementById("chatInput");
  const text  = _currentChatId === 'public' ? window.BariqProfanity.mask(input.value.trim()) : input.value.trim();
  if (!text) return;
  _isSending = true; _lastSendTime = now;
  const sendBtn = document.getElementById("chatSendBtn");
  sendBtn.disabled = true;
  input.value = ""; input.focus();
  const isPrivate = _currentChatId !== "public";
  const colPath   = chatColPath(_currentChatId);
  // ✅ World Isolation: Public Chat فقط — activeWorldContext() المصدر الوحيد، ولا قيمة وهمية لو لا يوجد عالم صالح
  const _worldId = (colPath === "messages" && typeof window.activeWorldContext === "function")
    ? window.activeWorldContext() : null;
  try {
    // ✅ الغرفة (privateChats/{chatId}) بتتأكّد/تتنشأ هنا بس — عند أول
    // إرسال فعلي — مش عند مجرد فتح/معاينة الشات (كانت بتتنشأ قبل كده
    // في startChatListener/openDirectChat وده اللي كان بيسبب ظهور
    // محادثات فاضية في قائمة DMs). ensurePrivateChatDoc نفسها لم تتغيّر.
    if (isPrivate) await ensurePrivateChatDoc(_currentChatId);
    const msgData = {
      text, uid: currentUser.uid, name: currentName, photo: currentPhoto,
      createdAt: serverTimestamp(),
      ...(_worldId ? { worldId: _worldId } : {}),
      ...(isPrivate ? { senderId: currentUser.uid, delivered: false, seen: false }
                    : { time: new Date().toLocaleTimeString("ar-EG",{hour:"2-digit",minute:"2-digit"}) })
    };
    if (_replyData) msgData.reply = {
      docId: _replyData.docId || "",
      name:  _replyData.name  || "",
      text:  _replyData.text  || "",
      ..._replyData.image ? { image: _replyData.image } : {},
      ..._replyData.audio ? { audio: true, fileName: _replyData.fileName||"" } : {},
      ..._replyData.pdf   ? { pdf:   true, fileName: _replyData.fileName||"" } : {},
      ..._replyData.file  ? { file:  true, fileName: _replyData.fileName||"" } : {},
    };
    window.BariqProfanity.payload(msgData, isPrivate ? null : 'public');
    await addDoc(collection(db, colPath), msgData);
    const _isTrueDM2 = isPrivate;
    if (_isTrueDM2) {
      _notifyPrivateMsg(_currentChatId, currentName, text).catch(() => {});
    } else {
      if (_replyData) _notifyReply(_replyData, currentName, text).catch(() => {});
      /* إشعار @ في الشات العام بس. الاسم المختار من القائمة = صفر قراءات،
         والمكتوب بالإيد = استعلام بادئة محدود (≤٢٠ صف). */
      window._notifyMentionsPublic?.(text, currentName, window._mentionTakePicked?.()).catch(() => {});
    }
    if (isPrivate) {
      const roomRef = doc(db, "privateChats", privateChatId(_currentChatId));
      updateDoc(roomRef, {
        lastMessage: text.length>60?text.slice(0,60)+"…":text,
        lastMessageAt: serverTimestamp(), lastSenderId: currentUser.uid
      }).catch(e=>{ if(e.code!=="permission-denied") console.warn("lastMsg update:",e.code); });
      // ✅ لو الشات ده كان فاضي (بدون privateChats/{chatId}) وقت فتحه، مستمع
      // الرسائل الحي كان اتقفل بـ permission-denied — نعيد ربطه دلوقتي بعد
      // ما المستند بقى موجود فعلاً، عشان الرسالة اللي بعتناها تظهر فورًا.
      if (window._dmNeedsRelisten === _currentChatId) {
        window._dmNeedsRelisten = null;
        window.startChatListener?.(_currentChatId);
      }
    }
  } catch(e) {
    toast("فشل إرسال الرسالة","error"); console.error(e); input.value = text;
  } finally {
    _isSending = false; sendBtn.disabled = false;
    cancelReply(); input.focus();
  }
};
