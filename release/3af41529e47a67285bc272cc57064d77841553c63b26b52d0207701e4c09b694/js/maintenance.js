/* ══════════════════════════════════════════
   MAINTENANCE MODE SYSTEM
   ▸ يقرأ حالة الصيانة من البوابة (كاش KV بمفتاح إصدار) — مفيش مستمع Firestore
   ▸ المالك فقط يتجاوز وضع الصيانة
   ▸ لا يسجل خروج المستخدمين ولا يحذف أي بيانات
══════════════════════════════════════════ */

const OWNER_UID = "XHFAXG1IhZRPVOzs32dZfpMkykj1";

let _maintEnabled = false;

/* ── تطبيق حالة الصيانة على الواجهة ── */
function _applyMaintenance() {
  const overlay = document.getElementById("maintenanceOverlay");
  if (!overlay) return;

  const uid    = window.currentUser?.uid;
  const bypass = uid === OWNER_UID;

  if (_maintEnabled && !bypass) {
    overlay.style.display = "block";
    document.body.style.overflow = "hidden";
  } else {
    overlay.style.display = "none";
    document.body.style.overflow = "";
  }

  _updateOwnerBadge(bypass);
}

/* ── شريط تنبيه صغير للمالك فقط عند تفعيل الصيانة ── */
function _updateOwnerBadge(isOwnerUser) {
  let badge = document.getElementById("maintenanceOwnerBadge");
  if (_maintEnabled && isOwnerUser) {
    if (!badge) {
      badge = document.createElement("div");
      badge.id = "maintenanceOwnerBadge";
      badge.style.cssText = "position:fixed;bottom:14px;inset-inline-start:14px;z-index:999998;background:#dc2626;color:#fff;padding:8px 14px;border-radius:10px;font-size:13px;font-family:'Cairo',sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.3);";
      badge.textContent = "⚠️ وضع الصيانة مُفعّل — الموقع مغلق عن المستخدمين";
      document.body.appendChild(badge);
    }
  } else if (badge) {
    badge.remove();
  }
}

/* ── تحديث واجهة لوحة المالك (الحالة والأزرار) ── */
function _updateMaintToggleUI() {
  const statusEl = document.getElementById("maintStatusText");
  const onBtn    = document.getElementById("maintOnBtn");
  const offBtn   = document.getElementById("maintOffBtn");

  if (statusEl) {
    statusEl.textContent = _maintEnabled ? "مُفعّل" : "غير مُفعّل";
    statusEl.style.color = _maintEnabled ? "#dc2626" : "#16a34a";
  }
  if (onBtn)  onBtn.disabled  = _maintEnabled;
  if (offBtn) offBtn.disabled = !_maintEnabled;
}

/* ── إعادة فحص الحالة (يُستدعى من index.html عند تغيّر المستخدم) ── */
window._maintenanceApply = _applyMaintenance;

/* ── تفعيل/إيقاف وضع الصيانة — للمالك فقط ── */
window.toggleMaintenance = async function(enable) {
  if (!window.isOwner || !window.isOwner()) {
    window.toast?.("غير مصرح", "error");
    return;
  }
  try {
    const token = await window.currentUser.getIdToken();
    const r = await fetch(GW + 'set', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !!enable })
    });
    if (!r.ok) throw Error('http-' + r.status);
    _maintEnabled = !!enable;
    _applyMaintenance();
    _updateMaintToggleUI();
    window.toast?.(enable ? "تم تفعيل وضع الصيانة ✓" : "تم إيقاف وضع الصيانة ✓");
  } catch (e) {
    window.toast?.("خطأ: " + (e.message || e), "error");
  }
};

/* ── قراءة واحدة من البوابة — مفيش onSnapshot ولا polling ── */
const GW = 'https://bliss-gateway.cairohbis.workers.dev/v1/maintenance/';

async function _load() {
  try {
    const user = window.currentUser;
    if (!user || typeof user.getIdToken !== 'function') { _maintEnabled = false; }
    else {
      const token = await user.getIdToken();
      const r = await fetch(GW + 'get', { headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store' });
      if (!r.ok) throw Error('maint-http');
      const j = await r.json();
      if (!j || j.source !== 'supabase' || !j.data) throw Error('maint-payload');
      _maintEnabled = j.data.enabled === true;
    }
  } catch (_) { _maintEnabled = false; }
  _applyMaintenance();
  _updateMaintToggleUI();
}

let _loadedFor = null;
window._maintenanceApply = function () {
  const uid = (window.currentUser && window.currentUser.uid) || null;
  _applyMaintenance();
  if (uid && uid !== _loadedFor) { _loadedFor = uid; void _load(); }
};
window.__maintenanceRefresh = _load;

_load();
