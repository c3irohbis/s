import { collection, doc, getDoc, getDocs, addDoc, updateDoc, serverTimestamp, query, orderBy, where, deleteField, limit } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

/* ══════════════════════════════════════════
   REPORT SYSTEM — نظام التبليغات
══════════════════════════════════════════ */
let _rptContext = null; // { type: "message"|"user", targetUid, targetName, msgId, msgText, chatId }
let _rptSelectedReason = null;
const RPT_COOLDOWN_MS = 30000; // 30s بين بلاغين
let _rptLastTime = 0;

function openReportModal(ctx) {
  if (!window.currentUser?.uid) { window.toast("يجب تسجيل الدخول أولاً", "error"); return; }
  if (ctx.targetUid === window.currentUser.uid) { window.toast("لا يمكنك التبليغ عن نفسك", "warn"); return; }
  _rptContext = ctx;
  _rptSelectedReason = null;
  // Reset UI
  document.querySelectorAll(".rpt-reason-btn").forEach(b => b.classList.remove("selected"));
  const otherWrap = document.getElementById("rptOtherWrap");
  const otherTxt  = document.getElementById("rptOtherText");
  const submitBtn = document.getElementById("rptSubmitBtn");
  if (otherWrap) otherWrap.style.display = "none";
  if (otherTxt)  otherTxt.value = "";
  if (submitBtn) submitBtn.disabled = true;
  // Target box
  const tbox = document.getElementById("rptTargetBox");
  if (tbox) {
    tbox.classList.add("show");
    if (ctx.type === "message") {
      tbox.innerHTML = `<div class="rpt-target-name"><i class="fa-solid fa-message" style="color:var(--muted);margin-left:6px;"></i>${window.esc(ctx.targetName)}</div>${ctx.msgText ? `<div class="rpt-target-msg">${window.esc(ctx.msgText)}</div>` : ""}`;
    } else {
      tbox.innerHTML = `<div class="rpt-target-name"><i class="fa-solid fa-user" style="color:var(--muted);margin-left:6px;"></i>${window.esc(ctx.targetName)}</div>`;
    }
  }
  const subEl = document.getElementById("rptSubtitle");
  if (subEl) subEl.textContent = ctx.type === "message" ? "تبليغ عن رسالة" : "تبليغ عن مستخدم";
  document.getElementById("reportModalBackdrop").classList.add("show");
  document.body.style.overflow = "hidden";
}
window.openReportModal = openReportModal;

function closeReportModal(e) {
  if (e && e.target !== document.getElementById("reportModalBackdrop")) return;
  document.getElementById("reportModalBackdrop").classList.remove("show");
  document.body.style.overflow = "";
  _rptContext = null;
  _rptSelectedReason = null;
}
window.closeReportModal = closeReportModal;

function selectReportReason(btn) {
  document.querySelectorAll(".rpt-reason-btn").forEach(b => b.classList.remove("selected"));
  btn.classList.add("selected");
  _rptSelectedReason = btn.dataset.reason;
  const otherWrap = document.getElementById("rptOtherWrap");
  if (otherWrap) otherWrap.style.display = _rptSelectedReason === "other" ? "block" : "none";
  const submitBtn = document.getElementById("rptSubmitBtn");
  if (submitBtn) submitBtn.disabled = false;
}
window.selectReportReason = selectReportReason;

async function submitReport() {
  if (!window.currentUser?.uid || !_rptContext || !_rptSelectedReason) return;
  // Anti-spam cooldown
  const now = Date.now();
  if (now - _rptLastTime < RPT_COOLDOWN_MS) {
    window.toast("يرجى الانتظار قبل إرسال بلاغ آخر", "warn"); return;
  }
  const submitBtn = document.getElementById("rptSubmitBtn");
  if (submitBtn) submitBtn.disabled = true;
  let reason = _rptSelectedReason;
  if (reason === "other") {
    const txt = (document.getElementById("rptOtherText")?.value || "").trim();
    if (!txt) { window.toast("يرجى كتابة سبب التبليغ", "warn"); if (submitBtn) submitBtn.disabled = false; return; }
    reason = txt;
  }
  // Check duplicate report on same message
  if (_rptContext.msgId) {
    try {
      const _t = await window.currentUser.getIdToken();
      const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/dup", {
        method: "POST",
        headers: { Authorization: "Bearer " + _t, "Content-Type": "application/json" },
        body: JSON.stringify({ msgId: _rptContext.msgId })
      });
      if (_r.ok) {
        const _j = await _r.json();
        if (_j?.data?.exists) {
          window.toast("لقد أرسلت بلاغاً على هذه الرسالة من قبل", "warn");
          if (submitBtn) submitBtn.disabled = false;
          return;
        }
      }
    } catch(_) {}
  }
  try {
    const reportData = {
      reporterUid:    window.currentUser.uid,
      reporterName:   window.currentName || window.currentUser.email || "مجهول",
      targetUid:      _rptContext.targetUid,
      targetName:     _rptContext.targetName || "مجهول",
      msgId:          _rptContext.msgId    || null,
      msgText:        _rptContext.msgText  || null,
      chatId:         _rptContext.chatId   || window._currentChatId || null,
      reason:         reason,
      type:           _rptContext.type || "message",
      status:         "open",
      createdAt:      serverTimestamp(),
      // Phase 1 / 5.1 — World Model: يُضاف فقط لو فيه عالم صالح حاليًا.
      // لا worldId: null، ولا افتراض is_2 — لو activeWorldContext() رجّعت null، الحقل ما يُكتبش أصلاً.
      ...((typeof window.activeWorldContext === "function" && window.activeWorldContext())
        ? { worldId: window.activeWorldContext() } : {}),
    };
    /* الكتابة بقت على البوابة: الهوية بتتحقق من التوكن على السيرفر، مش من الكلاينت */
    const _tok = await window.currentUser.getIdToken();
    const _world = (typeof window.activeWorldContext === "function" && window.activeWorldContext()) || "";
    const _gwRes = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/create", {
      method: "POST",
      headers: { "Authorization": "Bearer " + _tok, "Content-Type": "application/json" },
      body: JSON.stringify({ world: _world, payload: reportData })
    });
    if (!_gwRes.ok) throw Error("report-create-" + _gwRes.status);
    _rptLastTime = Date.now();
    window.toast("تم إرسال البلاغ بنجاح", "success");
    document.getElementById("reportModalBackdrop").classList.remove("show");
    document.body.style.overflow = "";
    _rptContext = null; _rptSelectedReason = null;
  } catch(e) {
  console.error("REPORT ERROR:", e);
  window.toast("فشل إرسال البلاغ، حاول مرة أخرى", "error");
  if (submitBtn) submitBtn.disabled = false;
}
}
window.submitReport = submitReport;

function ctxReport() {
  window.hideMsgCtxMenu();
  if (!window._ctxData || !window._ctxDocId) return;
  const targetUid  = window._ctxData.uid || window._ctxData.senderId || null;
  const targetName = window._ctxData.name || window._ctxData.senderName || "مستخدم";
  const msgText    = window._ctxData.text || null;
  openReportModal({
    type:       "message",
    targetUid:  targetUid,
    targetName: targetName,
    msgId:      window._ctxDocId,
    msgText:    msgText,
    chatId:     window._currentChatId || null,
  });
}
window.ctxReport = ctxReport;

/* ── Owner: load & display reports ── */
let _ownerReportsAll  = [];
let _ownerReportsFilter = "all";

async function loadOwnerReports() {
  const listEl = document.getElementById("ownerReportsList");
  if (!listEl) return;
  listEl.innerHTML = `<div class="spinner" style="margin:24px auto;"></div>`;
  try {
    /* البوابة أولاً (كاش بمفتاح إصدار) — Firestore fallback للتاريخ فقط */
    let _rows = null;
    try {
      const _tok = await window.currentUser.getIdToken();
      const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/list", {
        headers: { "Authorization": "Bearer " + _tok }, cache: "no-store"
      });
      if (_r.ok) {
        const _j = await _r.json();
        if (_j && _j.source === "supabase" && Array.isArray(_j.data?.reports)) {
          /* الـpayload فيه createdAt بتاع serverTimestamp — لازم ما يغطّيش created_at الحقيقي */
          _rows = _j.data.reports.map(r => { const _p = Object.assign({}, r.payload || {}); delete _p.createdAt; return Object.assign(_p, { id: r.id, status: r.status, createdAt: r.created_at }); });
        }
      }
    } catch (_) {}
    if (!_rows) {
      const q = query(collection(window.db, "reports"), orderBy("createdAt", "desc"), limit(100));
      const snap = await getDocs(q);
      _rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    _ownerReportsAll = _rows;
    // Count stats
    let open = 0, resolved = 0, rejected = 0;
    _ownerReportsAll.forEach(r => {
      if (r.status === "open" || r.status === "reviewing") open++;
      else if (r.status === "resolved") resolved++;
      else if (r.status === "rejected") rejected++;
    });
    const oEl = document.getElementById("rptStatOpen");
    const dEl = document.getElementById("rptStatDone");
    const rEl = document.getElementById("rptStatRej");
    if (oEl) oEl.textContent = open;
    if (dEl) dEl.textContent = resolved;
    if (rEl) rEl.textContent = rejected;
    const subEl = document.getElementById("rptOwnerSub");
    if (subEl) subEl.textContent = `${_ownerReportsAll.length} بلاغ · ${open} مفتوح`;
    _renderOwnerReports();
  } catch(e) {
    listEl.innerHTML = `<div class="empty-state">فشل تحميل البلاغات</div>`;
  }
}
window.loadOwnerReports = loadOwnerReports;

function filterOwnerReports(btn) {
  document.querySelectorAll(".rpt-admin-tab").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  _ownerReportsFilter = btn.dataset.filter;
  _renderOwnerReports();
}
window.filterOwnerReports = filterOwnerReports;

function _renderOwnerReports() {
  const listEl = document.getElementById("ownerReportsList");
  if (!listEl) return;
  let data = _ownerReportsAll;
  if (_ownerReportsFilter !== "all") {
    if (_ownerReportsFilter === "open") data = data.filter(r => r.status === "open" || r.status === "reviewing");
    else data = data.filter(r => r.status === _ownerReportsFilter);
  }
  if (!data.length) { listEl.innerHTML = `<div class="empty-state">لا توجد بلاغات</div>`; return; }
  listEl.innerHTML = data.map(r => {
    const statusLabel = { open: "مفتوح", reviewing: "قيد المراجعة", resolved: "معالج", rejected: "مرفوض" }[r.status] || r.status;
    let date = "—";
    try { const ts = r.createdAt?.toDate?.() || new Date(r.createdAt); date = ts.toLocaleDateString("ar-EG", { day:"numeric", month:"short", year:"numeric" }); } catch(_) {}
    const msgBox = r.msgText ? `<div class="rpt-rc-msg-box"><i class="fa-solid fa-quote-right" style="color:var(--muted);margin-left:6px;"></i>${window.esc(r.msgText)}</div>` : "";
    const hasMsgDelete = r.msgId && r.chatId;
    const delBtnHtml = hasMsgDelete
      ? `<button class="rpt-act-btn del-msg" onclick="ownerDeleteReportedMsg('${window.esc(r.id)}','${window.esc(r.chatId)}','${window.esc(r.msgId)}')"><i class="fa-solid fa-trash"></i> حذف الرسالة</button>`
      : "";
    return `
    <div class="rpt-report-card status-${r.status}" id="rptCard-${r.id}">
      <div class="rpt-rc-hdr">
        <span class="rpt-rc-badge ${r.status}">${statusLabel}</span>
        <span class="rpt-rc-reason">${window.esc(r.reason)}</span>
        <span class="rpt-rc-date">${date}</span>
      </div>
      <div class="rpt-rc-row">
        <div class="rpt-rc-person">
          <div class="rpt-rc-person-lbl">المبلغ</div>
          <div class="rpt-rc-person-name">${window.esc(r.reporterName || "—")}</div>
          <div class="rpt-rc-person-uid">${window.esc(r.reporterUid || "")}</div>
        </div>
        <div class="rpt-rc-person">
          <div class="rpt-rc-person-lbl">المبلغ عنه</div>
          <div class="rpt-rc-person-name">${window.esc(r.targetName || "—")}</div>
          <div class="rpt-rc-person-uid">${window.esc(r.targetUid || "")}</div>
        </div>
      </div>
      ${msgBox}
      <div class="rpt-rc-actions">
        <button class="rpt-act-btn resolve"  onclick="updateReportStatus('${r.id}','resolved')"><i class="fa-solid fa-check"></i> قبول</button>
        <button class="rpt-act-btn reject"   onclick="updateReportStatus('${r.id}','rejected')"><i class="fa-solid fa-xmark"></i> رفض</button>
        <button class="rpt-act-btn review"   onclick="updateReportStatus('${r.id}','reviewing')"><i class="fa-solid fa-eye"></i> مراجعة</button>
        ${delBtnHtml}
        <button class="rpt-act-btn profile"  onclick="openProfileViewModal('${window.esc(r.targetUid)}')"><i class="fa-solid fa-id-card"></i> البروفايل</button>
      </div>
    </div>`;
  }).join("");
}

async function updateReportStatus(reportId, status) {
  try {
    const _t = await window.currentUser.getIdToken();
    const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/status", {
      method: "POST",
      headers: { Authorization: "Bearer " + _t, "Content-Type": "application/json" },
      body: JSON.stringify({ id: reportId, status })
    });
    if (!_r.ok) throw new Error("status-" + _r.status);
    const idx = _ownerReportsAll.findIndex(r => r.id === reportId);
    if (idx !== -1) _ownerReportsAll[idx].status = status;
    _renderOwnerReports();
    // refresh stats
    let open = 0, resolved = 0, rejected = 0;
    _ownerReportsAll.forEach(r => {
      if (r.status === "open" || r.status === "reviewing") open++;
      else if (r.status === "resolved") resolved++;
      else if (r.status === "rejected") rejected++;
    });
    const oEl = document.getElementById("rptStatOpen");
    const dEl = document.getElementById("rptStatDone");
    const rEl = document.getElementById("rptStatRej");
    if (oEl) oEl.textContent = open;
    if (dEl) dEl.textContent = resolved;
    if (rEl) rEl.textContent = rejected;
    window.toast("تم تحديث حالة البلاغ", "success");
  } catch(e) { window.toast("فشل تحديث الحالة", "error"); }
}
window.updateReportStatus = updateReportStatus;

// معرّف محادثة خاصة صالح فقط: uid1_uid2 (كل جزء معرّف مستخدم Firebase). أي شيء آخر (مثل معرّف غرفة قديم) ليس DM
function _isDmChatId(id) { return typeof id === "string" && /^[A-Za-z0-9]{20,}_[A-Za-z0-9]{20,}$/.test(id); }


/* ── مساعدات البوابة: كل كتابة بلاغ/رسالة بتمر من السيرفر ── */
async function _gwReportStatus(reportId, status) {
  const t = await window.currentUser.getIdToken();
  const r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/status", {
    method: "POST",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify({ id: reportId, status })
  });
  if (r.status === 403) throw new Error("forbidden");
  if (!r.ok) throw new Error("status-" + r.status);
  return true;
}
async function _gwDeleteMessage(chatId, msgId, reportId) {
  const t = await window.currentUser.getIdToken();
  const r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/delete-message", {
    method: "POST",
    headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" },
    body: JSON.stringify({ chatId, msgId, reportId })
  });
  if (r.status === 403) throw new Error("forbidden");
  if (!r.ok) throw new Error("delete-" + r.status);
  return true;
}

async function ownerDeleteReportedMsg(reportId, chatId, msgId) {
  if (!chatId || !msgId) return;
  try {
    if (chatId !== "public" && !_isDmChatId(chatId)) {
      // بلاغ قديم على رسالة غرفة (الميزة اتشالت): بدون حذف رسالة، البلاغ يتقفل كمرفوض
      await _gwReportStatus(reportId, "rejected");
      const _li = _ownerReportsAll.findIndex(r => r.id === reportId);
      if (_li !== -1) _ownerReportsAll[_li].status = "rejected";
      _renderOwnerReports();
      window.toast("البلاغ على رسالة غرفة محذوفة: اتقفل بدون حذف رسالة", "info");
      return;
    }
    await _gwDeleteMessage(chatId, msgId, reportId);
    /* تحديث فوري للمخزَّن المحلي + كاش الجهاز، بدل ما النص القديم يفضل ظاهر لحد reload */
    try { window._chatLocalStore?.apply(msgId, { deleted: true, text: "تم حذف هذه الرسالة", image: null, audio: null, pdf: null, fileUrl: null }, chatId); } catch (_) {}
    const idx = _ownerReportsAll.findIndex(r => r.id === reportId);
    if (idx !== -1) _ownerReportsAll[idx].status = "resolved";
    _renderOwnerReports();
    window.toast("تم حذف الرسالة وإغلاق البلاغ", "success");
  } catch(e) { window.toast("فشل حذف الرسالة", "error"); }
}
window.ownerDeleteReportedMsg = ownerDeleteReportedMsg;

/* ══════════════════════════════════════════
   ADMIN REPORTS — نظام التبليغات للأدمن
   صلاحيات الأدمن فقط — بدون أدوات المالك
══════════════════════════════════════════ */
let _adminReportsAll    = [];
let _adminReportsFilter = "all";

async function loadAdminReports() {
  if (!window.isAdmin()) return;
  const listEl = document.getElementById("adminReportsList");
  if (!listEl) return;
  listEl.innerHTML = `<div class="spinner" style="margin:24px auto;"></div>`;
  try {
    /* البوابة أولاً — السيرفر بيرجّع عالم الأدمن بس */
    let _allFetched = null;
    try {
      const _t = await window.currentUser.getIdToken();
      const _r = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/reports/list", { headers: { Authorization: "Bearer " + _t }, cache: "no-store" });
      if (_r.ok) {
        const _j = await _r.json();
        if (_j && _j.source === "supabase" && Array.isArray(_j.data?.reports)) {
          _allFetched = _j.data.reports.map(r => { const _p = Object.assign({}, r.payload || {}); delete _p.createdAt; return Object.assign(_p, { id: r.id, status: r.status, createdAt: r.created_at }); });
        }
      }
    } catch (_) {}
    if (!_allFetched) {
      const q = query(collection(window.db, "reports"), orderBy("createdAt", "desc"), limit(100));
      const snap = await getDocs(q);
      _allFetched = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    // ✅ Admin Isolation: الأونر يبقى Global بلا فلترة — الأدمن العادي يرى فقط
    // البلاغات اللي report.worldId بتاعها يطابق عالمه. بلاغ بلا worldId لا
    // يُعامَل كأنه تابع لعالم الأدمن.
    const _isOwnerNow = !!(window.isOwner && window.isOwner());
    const _myWorld    = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
    _adminReportsAll = _isOwnerNow ? _allFetched : _allFetched.filter(r => r.worldId === _myWorld);
    let open = 0, resolved = 0, rejected = 0;
    _adminReportsAll.forEach(r => {
      if (r.status === "open" || r.status === "reviewing") open++;
      else if (r.status === "resolved") resolved++;
      else if (r.status === "rejected") rejected++;
    });
    const oEl = document.getElementById("rptAdminStatOpen");
    const dEl = document.getElementById("rptAdminStatDone");
    const rEl = document.getElementById("rptAdminStatRej");
    if (oEl) oEl.textContent = open;
    if (dEl) dEl.textContent = resolved;
    if (rEl) rEl.textContent = rejected;
    const subEl = document.getElementById("rptAdminSub");
    if (subEl) subEl.textContent = `${_adminReportsAll.length} بلاغ · ${open} مفتوح`;
    _renderAdminReports();
  } catch(e) {
    listEl.innerHTML = `<div class="empty-state">فشل تحميل البلاغات</div>`;
  }
}
window.loadAdminReports = loadAdminReports;

function filterAdminReports(btn) {
  document.querySelectorAll("#page-admin .rpt-admin-tab").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  _adminReportsFilter = btn.dataset.filter;
  _renderAdminReports();
}
window.filterAdminReports = filterAdminReports;

function _renderAdminReports() {
  const listEl = document.getElementById("adminReportsList");
  if (!listEl) return;
  let data = _adminReportsAll;
  if (_adminReportsFilter !== "all") {
    if (_adminReportsFilter === "open") data = data.filter(r => r.status === "open" || r.status === "reviewing");
    else data = data.filter(r => r.status === _adminReportsFilter);
  }
  if (!data.length) { listEl.innerHTML = `<div class="empty-state">لا توجد بلاغات</div>`; return; }
  listEl.innerHTML = data.map(r => {
    const statusLabel = { open: "مفتوح", reviewing: "قيد المراجعة", resolved: "معالج", rejected: "مرفوض" }[r.status] || r.status;
    let date = "—";
    try { const ts = r.createdAt?.toDate?.() || new Date(r.createdAt); date = ts.toLocaleDateString("ar-EG", { day:"numeric", month:"short", year:"numeric" }); } catch(_) {}
    const msgBox = r.msgText ? `<div class="rpt-rc-msg-box"><i class="fa-solid fa-quote-right" style="color:var(--muted);margin-left:6px;"></i>${window.esc(r.msgText)}</div>` : "";
    // الأدمن يستطيع حذف الرسالة إذا كانت صلاحياته تسمح (window.isAdmin)
    const hasMsgDelete = r.msgId && r.chatId;
    const delBtnHtml = hasMsgDelete
      ? `<button class="rpt-act-btn del-msg" onclick="adminDeleteReportedMsg('${window.esc(r.id)}','${window.esc(r.chatId)}','${window.esc(r.msgId)}')"><i class="fa-solid fa-trash"></i> حذف الرسالة</button>`
      : "";
    return `
    <div class="rpt-report-card status-${r.status}" id="rptAdminCard-${r.id}">
      <div class="rpt-rc-hdr">
        <span class="rpt-rc-badge ${r.status}">${statusLabel}</span>
        <span class="rpt-rc-reason">${window.esc(r.reason)}</span>
        <span class="rpt-rc-date">${date}</span>
      </div>
      <div class="rpt-rc-row">
        <div class="rpt-rc-person">
          <div class="rpt-rc-person-lbl">المبلغ</div>
          <div class="rpt-rc-person-name">${window.esc(r.reporterName || "—")}</div>
          <div class="rpt-rc-person-uid">${window.esc(r.reporterUid || "")}</div>
        </div>
        <div class="rpt-rc-person">
          <div class="rpt-rc-person-lbl">المبلغ عنه</div>
          <div class="rpt-rc-person-name">${window.esc(r.targetName || "—")}</div>
          <div class="rpt-rc-person-uid">${window.esc(r.targetUid || "")}</div>
        </div>
      </div>
      ${msgBox}
      <div class="rpt-rc-actions">
        <button class="rpt-act-btn resolve"  onclick="adminUpdateReportStatus('${r.id}','resolved')"><i class="fa-solid fa-check"></i> قبول</button>
        <button class="rpt-act-btn reject"   onclick="adminUpdateReportStatus('${r.id}','rejected')"><i class="fa-solid fa-xmark"></i> رفض</button>
        <button class="rpt-act-btn review"   onclick="adminUpdateReportStatus('${r.id}','reviewing')"><i class="fa-solid fa-eye"></i> مراجعة</button>
        ${delBtnHtml}
        <button class="rpt-act-btn profile"  onclick="openProfileViewModal('${window.esc(r.targetUid)}')"><i class="fa-solid fa-id-card"></i> البروفايل</button>
      </div>
    </div>`;
  }).join("");
}

async function adminUpdateReportStatus(reportId, status) {
  if (!window.isAdmin()) return;
  try {
    // ✅ Admin Isolation: تحقق مباشر من عالم البلاغ قبل أي تعديل — بيتم حتى
    // لو اتنادت الدالة مباشرة من غير المرور بالقائمة المفلترة. الأونر يتجاوز.
    /* العزل بقى على السيرفر: app_report_set_status بيرفض أدمن خارج عالمه */
    try { await _gwReportStatus(reportId, status); }
    catch (e) {
      if (String(e.message) === "forbidden") { window.toast("غير مصرح — هذا البلاغ لا يتبع عالمك", "error"); return; }
      throw e;
    }
    const idx = _adminReportsAll.findIndex(r => r.id === reportId);
    if (idx !== -1) _adminReportsAll[idx].status = status;
    _renderAdminReports();
    let open = 0, resolved = 0, rejected = 0;
    _adminReportsAll.forEach(r => {
      if (r.status === "open" || r.status === "reviewing") open++;
      else if (r.status === "resolved") resolved++;
      else if (r.status === "rejected") rejected++;
    });
    const oEl = document.getElementById("rptAdminStatOpen");
    const dEl = document.getElementById("rptAdminStatDone");
    const rEl = document.getElementById("rptAdminStatRej");
    if (oEl) oEl.textContent = open;
    if (dEl) dEl.textContent = resolved;
    if (rEl) rEl.textContent = rejected;
    window.toast("تم تحديث حالة البلاغ", "success");
  } catch(e) { window.toast("فشل تحديث الحالة", "error"); }
}
window.adminUpdateReportStatus = adminUpdateReportStatus;

async function adminDeleteReportedMsg(reportId, chatId, msgId) {
  if (!window.isAdmin() || !chatId || !msgId) return;
  try {
    // ✅ Admin Isolation: تحقق من عالم البلاغ قبل أي حذف — يشمل حالة الرسالة
    // الخاصة (privateChats) بدون توسيع صلاحيات الأدمن عليها. الأونر يتجاوز.
    if (chatId !== "public" && !_isDmChatId(chatId)) {
      try { await _gwReportStatus(reportId, "rejected"); }
      catch (e) {
        if (String(e.message) === "forbidden") { window.toast("غير مصرح — هذا البلاغ لا يتبع عالمك", "error"); return; }
        throw e;
      }
      const _li = _adminReportsAll.findIndex(r => r.id === reportId);
      if (_li !== -1) _adminReportsAll[_li].status = "rejected";
      _renderAdminReports();
      window.toast("البلاغ على رسالة غرفة محذوفة: اتقفل بدون حذف رسالة", "info");
      return;
    }
    try { await _gwDeleteMessage(chatId, msgId, reportId); }
    catch (e) {
      if (String(e.message) === "forbidden") { window.toast("غير مصرح — هذا البلاغ لا يتبع عالمك", "error"); return; }
      throw e;
    }
    try { window._chatLocalStore?.apply(msgId, { deleted: true, text: "تم حذف هذه الرسالة", image: null, audio: null, pdf: null, fileUrl: null }, chatId); } catch (_) {}
    const idx = _adminReportsAll.findIndex(r => r.id === reportId);
    if (idx !== -1) _adminReportsAll[idx].status = "resolved";
    _renderAdminReports();
    window.toast("تم حذف الرسالة وإغلاق البلاغ", "success");
  } catch(e) { window.toast("فشل حذف الرسالة", "error"); }
}
window.adminDeleteReportedMsg = adminDeleteReportedMsg;

