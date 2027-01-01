/* ══════════════════════════════════════════
   js/audit-log.js — سجل العمليات الإدارية
   منقول من index.html بدون أي تغيير في المنطق —
   فقط استبدال المراجع المحلية (isAdmin/isOwner/currentUser/db/esc/currentRole/currentName)
   بمراجع window المكافئة (نفس القيم، نفس السلوك تماماً).
   يكتب في auditLogs/{logId}
══════════════════════════════════════════ */
import {
  addDoc, collection, serverTimestamp, query, orderBy, limit, getDocs
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const AUDIT_ACTIONS = Object.freeze({
  BAN_USER:         'ban_user',
  UNBAN_USER:       'unban_user',
  CHAT_BAN:         'chat_ban',
  CHAT_UNBAN:       'chat_unban',
  PROMOTE_ADMIN:    'promote_admin',
  DEMOTE_ADMIN:     'demote_admin',
  DELETE_MESSAGE:   'delete_message',
  DELETE_NEWS:      'delete_news',
  DELETE_SECTION:   'delete_section',
  CREATE_ROOM:      'create_room',
  DELETE_ROOM:      'delete_room',
  OWNER_SELF_UNBAN: 'owner_self_unban',
  ADMIN_VIEW_OPEN:  'admin_view_open',
  ADMIN_VIEW_CLOSE: 'admin_view_close',
});

async function writeAuditLog(action, details = {}, targetUid = null, targetName = null) {
  const db = window.db;
  const currentUser = window.currentUser;
  if (!window.isAdmin?.() || !currentUser?.uid) return;
  try {
    // actorRole مأخوذ من currentRole الذي يُحمَّل من Firestore عند تسجيل الدخول
    // Rules تتحقق منه server-side: actorRole == myRole()
    // لا يمكن تزويره لأن Rules تقيّده بالقيمة الفعلية في Firestore
    const logEntry = {
      action,
      actorUid:   currentUser.uid,
      actorName:  window.getCurrentName?.() || 'unknown',
      actorRole:  window.getCurrentRole?.() || 'user',  // verified by Firestore Rules
      timestamp:  serverTimestamp(),
      ...(targetUid  ? { targetUid }  : {}),
      ...(targetName ? { targetName } : {}),
      // Phase 1 / 5.1 — World Model: يُضاف فقط لو فيه عالم صالح حاليًا.
      // لا worldId: null، ولا افتراض is_2 — لو activeWorldContext() رجّعت null، الحقل ما يُكتبش أصلاً.
      ...((typeof window.activeWorldContext === "function" && window.activeWorldContext())
        ? { worldId: window.activeWorldContext() } : {}),
      ...details
    };
    /* الكتابة عبر البوابة: الهوية من التوكن على السيرفر، مفيش كتابة مباشرة */
    const _tok = await window.currentUser.getIdToken();
    const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/audit/append", {
      method: "POST",
      headers: { Authorization: "Bearer " + _tok, "Content-Type": "application/json" },
      body: JSON.stringify({ world: logEntry.worldId || "", action, payload: logEntry })
    });
    if (!_r.ok) throw new Error("audit-" + _r.status);
  } catch(e) {
    console.warn('AuditLog write failed:', e.code, e.message);
  }
}

async function loadAuditLogs(containerId = 'auditLogsList') {
  const el = document.getElementById(containerId);
  if (!el) return;
  if (!window.isOwner?.()) { el.innerHTML = '<div class="empty-state">غير مصرح</div>'; return; }
  el.innerHTML = '<div class="spinner"></div>';
  try {
    const db = window.db;
    const esc = window.esc;
    /* البوابة أولاً (كاش بمفتاح إصدار) — Firestore fallback للتاريخ فقط */
    let _logs = null;
    try {
      const _tok = await window.currentUser.getIdToken();
      const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/audit/list", { headers: { Authorization: "Bearer " + _tok }, cache: "no-store" });
      if (_r.ok) {
        const _j = await _r.json();
        if (_j && _j.source === "supabase" && Array.isArray(_j.data?.entries)) {
          _logs = _j.data.entries.map(r => {
            const pl = r.payload || {};
            return Object.assign({}, pl, {
              id: r.id, action: r.action, actorUid: r.actor_uid,
              timestamp: { toDate: () => new Date(r.created_at) },
              worldId: r.world_id || pl.worldId || ""
            });
          });
        }
      }
    } catch (_) {}
    if (!_logs) {
      const q = query(collection(db, 'auditLogs'), orderBy('timestamp', 'desc'), limit(50));
      const snap = await getDocs(q);
      _logs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    if (!_logs.length) { el.innerHTML = '<div class="empty-state">لا توجد سجلات بعد</div>'; return; }
    const snap = { docs: _logs.map(x => ({ data: () => x })), empty: !_logs.length, forEach: (fn) => _logs.forEach(x => fn({ data: () => x })) };
    el.innerHTML = '';
    const _auditLabels = {
      ban_user:         { label: '🚫 حظر حساب',          color: 'var(--bt-hex-fca5a5)' },
      unban_user:       { label: '✅ رفع حظر حساب',       color: 'var(--bt-hex-86efac)' },
      chat_ban:         { label: '🔇 حظر شات',             color: 'var(--bt-hex-fcd34d)' },
      chat_unban:       { label: '🔊 رفع حظر شات',        color: 'var(--bt-hex-5eead4)' },
      promote_admin:    { label: '⬆️ ترقية أدمن',          color: 'var(--bt-hex-fb923c)' },
      demote_admin:     { label: '⬇️ تنزيل أدمن',          color: 'var(--bt-hex-93c5fd)' },
      delete_message:   { label: '💬 حذف رسالة',           color: 'var(--bt-hex-fca5a5)' },
      delete_news:      { label: '📰 حذف خبر',             color: 'var(--bt-hex-fca5a5)' },
      delete_section:   { label: '🏫 حذف سكشن',            color: 'var(--bt-hex-fca5a5)' },
      create_room:      { label: '🏠 إنشاء غرفة',          color: 'var(--bt-hex-86efac)' },
      delete_room:      { label: '🗑️ حذف غرفة',            color: 'var(--bt-hex-fca5a5)' },
      owner_self_unban: { label: '👑 فك حظر الأونر',       color: 'var(--bt-hex-c9a96e)' },
      admin_view_open:  { label: '👁 فتح حساب للمشاهدة',    color: 'var(--bt-hex-f97316)' },
      admin_view_close: { label: '🚪 إغلاق وضع المشاهدة',   color: 'var(--bt-hex-9ca3af)' },
    };
    snap.forEach(d => {
      const log = d.data();
      const ts  = log.timestamp?.toDate?.() || new Date();
      const timeStr = ts.toLocaleString('ar-EG', { day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' });
      const info = _auditLabels[log.action] || { label: log.action, color: 'var(--bt-hex-9ca3af)' };
      const row = document.createElement('div');
      row.style.cssText = 'padding:10px 12px;margin:4px 0;border-radius:10px;border:1px solid var(--bt-x-255-255-255-60);background:var(--bt-w-20);font-size:12px;display:flex;flex-direction:column;gap:4px;';
      row.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-weight:700;color:${info.color}">${info.label}</span>
          <span style="color:var(--muted);font-size:10px">${timeStr}</span>
        </div>
        <div style="color:var(--muted)">
          بواسطة: <span style="color:var(--text);font-weight:600">${esc(log.actorName||'—')}</span>
          <span style="color:var(--gold);font-size:10px">(${log.actorRole||'—'})</span>
          ${log.targetName ? ` → <span style="color:var(--text)">${esc(log.targetName)}</span>` : ''}
        </div>
        ${log.msgPreview ? `<div style="color:var(--muted);font-size:11px;font-style:italic">"${esc(log.msgPreview)}"</div>` : ''}
        ${log.combined   ? `<div style="color:var(--gold);font-size:11px">${esc(log.combined)}</div>` : ''}
      `;
      el.appendChild(row);
    });
  } catch(e) {
    el.innerHTML = `<div class="empty-state">خطأ: ${esc(e.code || e.message)}</div>`;
    console.error(e);
  }
}

window.AUDIT_ACTIONS  = AUDIT_ACTIONS;
window.writeAuditLog  = writeAuditLog;
window.loadAuditLogs  = loadAuditLogs;
