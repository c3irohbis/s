/* split from u-rooms.js: session-end listener cleanup (the rooms feature was removed) */
import { __set__fcmNotifsUnsub, _fcmNotifsUnsub } from "./b-fcm-notif.js";
import { __set__selfListenerUnsub, _selfListenerUnsub } from "./t-self-listener.js";
// نهاية الجلسة بدون إعادة تحميل (خروج/تبديل حساب): أغلق مستمعات الدردشة المرتبطة بالحساب
// (كانت تُغلق في doLogout فقط، وهو يعيد تحميل الصفحة)
window._chatSessionListenersStop = function () {
  window._cleanupPollListeners?.();
  // مستمعات ومؤقتات أخرى تخص الحساب السابق (كانت تُغلق في doLogout فقط)؛ كلها تُعاد عند الدخول التالي:
  if (_selfListenerUnsub) { try { _selfListenerUnsub(); } catch(e) {} __set__selfListenerUnsub(null); } // users/<أنا>
  if (_fcmNotifsUnsub)    { try { _fcmNotifsUnsub(); } catch(e) {} __set__fcmNotifsUnsub(null); }       // fcmNotifications
  window.qnStopListening?.();            // quickNotifications (عالم + عام)
  try { window._npReset?.(); } catch(e) {} // قائمة الإشعارات: تفريغ حالة الجلسة عند تبديل الحساب
  window._stopChatListener?.();          // رسائل/تفاعلات المحادثة المفتوحة
};
