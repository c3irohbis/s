/**
 * ══════════════════════════════════════════
 *   MILITARY SERVICE MODULE — الخدمة العسكرية
 *   مكتبة مواد (فيديو/PDF/صوت) — كل التحكم للمالك، المشاهدة والتحميل للجميع
 *
 *   ▸ ملف مستقل بالكامل — لا يعدّل أي منطق في أي نظام آخر
 *   ▸ نفس معمارية grades.js تمامًا (استيراد ديناميكي لـ Firestore،
 *     window.MilitaryModule.open/close، جذر ثابت في index.html)
 *   ▸ يعيد استخدام: window.db, window.currentUser, window.isOwner,
 *     window.toast، وبيانات Cloudinary العامة المستخدمة أصلاً في المشروع
 * ══════════════════════════════════════════
 */

(function () {
  "use strict";
  // أي رابط بيتحط في attribute بيتهرّب الأول: يمنع كسر الـattribute بأي محتوى قديم في القاعدة.
  function _safeUrl(u) {
    var v = String(u == null ? "" : u);
    if (!/^https:\/\//i.test(v)) return "";
    return v.replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }

  if (window.__militaryModuleLoaded) return;
  window.__militaryModuleLoaded = true;

  // تهيئة الكائن أولًا — قبل أي إسناد لأي خاصية عليه في باقي الملف
  window.MilitaryModule = window.MilitaryModule || {};

  /* ─────────────────────────────────────────
     Firebase — نفس نمط الاستيراد الديناميكي المستخدم في grades.js
  ───────────────────────────────────────── */

  /* ─────────────────────────────────────────
     رفع موثق عبر Worker الخاص بالمشروع
     المكتبة تدعم الفيديو والملفات مع تحقق الخادم من النوع والحجم،
     لأن هذه المكتبة مخصصة لرفع الفيديوهات التعليمية عمدًا
  ───────────────────────────────────────── */

  function _detectType(file) {
    const t = file.type || "";
    const n = (file.name || "").toLowerCase();
    if (t.startsWith("video/")) return "video";
    if (t === "application/pdf" || n.endsWith(".pdf")) return "pdf";
    if (t.startsWith("audio/")) return "audio";
    return "other";
  }
  function _typeIcon(type) {
    return { video: "fa-solid fa-video", pdf: "fa-solid fa-file-pdf", audio: "fa-solid fa-headphones" }[type] || "fa-solid fa-file-lines";
  }
  function _typeLabel(type) {
    return { video: "فيديو", pdf: "PDF", audio: "صوتي" }[type] || "ملف";
  }
  function _fmtSize(bytes) {
    if (!bytes) return "";
    const kb = bytes / 1024;
    if (kb < 1024) return kb.toFixed(0) + " KB";
    return (kb / 1024).toFixed(1) + " MB";
  }
  function _esc(s) {
    return (s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  // رابط تحميل فعلي (يجبر المتصفح على التحميل بدل الفتح) عبر علم fl_attachment في Cloudinary
  // (خاصية download العادية في HTML لا تعمل بشكل موثوق مع روابط من نطاق مختلف)
  function _downloadUrl(url) {
    return url.includes("/upload/") ? url.replace("/upload/", "/upload/fl_attachment/") : url;
  }

  async function _uploadWithProgress(file, onProgress) {
 const {uploadMedia}=await import(new URL('js/media-upload.js',document.baseURI).href);
 return uploadMedia(file,p=>onProgress(p.pct),'military');
}

  /* ─────────────────────────────────────────
     الحالة
  ───────────────────────────────────────── */
  let _unsub     = null;
  let _materials = [];
  let _curFilter = "all";   // all | video | pdf | audio | other
  let _curSearch = "";

  const _SQL_KEYS = ["title", "description", "type", "url", "fileName", "mimeType", "size", "cloudPublicId", "cloudResourceType", "sortOrder"];
  function _sqlData(id, patch) {
    const m = _materials.find(x => x.id === id);
    if (!m) throw new Error("military-missing-item");
    const o = {};
    _SQL_KEYS.forEach(k => { if (m[k] !== undefined && m[k] !== null) o[k] = m[k]; });
    o.pinned = !!m.pinnedAt;
    return { ...o, ...patch };
  }
  function _revOf(id) {
    const r = _materials.find(x => x.id === id)?.__revision;
    if (!Number.isInteger(r) || r < 1) throw new Error("military-missing-revision");
    return r;
  }
  function _root() { return document.getElementById("military-app-root"); }
  function _isOwnerUser() { return !!(window.isOwner && window.isOwner()); }

  /* ─────────────────────────────────────────
     الترتيب: المثبَّت أولًا (الأحدث تثبيتًا أعلى)، ثم حسب sortOrder تنازليًا
     (sortOrder الافتراضي = وقت الإنشاء بالمللي ثانية، فتظهر الأحدث أولًا تلقائيًا،
     ويستخدمه المالك أيضًا لإعادة الترتيب اليدوي عبر التبديل بين عنصرين متجاورين)
  ───────────────────────────────────────── */
  function _sortMaterials(list) {
    return [...list].sort((a, b) => {
      const pa = a.pinnedAt ? 1 : 0, pb = b.pinnedAt ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (pa && pb) {
        const ta = a.pinnedAt?.toMillis?.() || 0, tb = b.pinnedAt?.toMillis?.() || 0;
        if (ta !== tb) return tb - ta;
      }
      return (b.sortOrder || 0) - (a.sortOrder || 0);
    });
  }

  /* ─────────────────────────────────────────
     الاستماع الفوري لقائمة المواد (Firestore)
  ───────────────────────────────────────── */
  async function _startListener() {
    if (_unsub) return;
    try {
      const uid = window.currentUser?.uid;
      if (!uid || !window.MilitarySQL) throw new Error("military-unavailable");
      _unsub = window.MilitarySQL.subscribe(uid, snap => {
        _materials = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        _renderList();
        window.MilitarySQL.markViewed(uid);
      }, () => {
        const body = document.getElementById("milBody");
        if (body) body.innerHTML = `<div class="mil-empty-state"><div class="mil-empty-title">تعذّر تحميل المواد</div></div>`;
      });
    } catch (e) {
      const body = document.getElementById("milBody");
      if (body) body.innerHTML = `<div class="mil-empty-state"><div class="mil-empty-title">تعذّر تحميل المواد</div></div>`;
    }
  }

  /* ─────────────────────────────────────────
     بناء الواجهة (Bottom Sheet — نفس أسلوب grades.js البصري)
  ───────────────────────────────────────── */
  function _buildShell() {
    const root = _root();
    if (!root) return;
    const isOwner = _isOwnerUser();
    root.innerHTML = `
        <div class="mil-sheet-header">
          <div class="mil-sheet-title"><span class="mascot-mil-title-slot"></span> الخدمة العسكرية</div>
          ${isOwner ? `
          <button class="mil-add-btn" id="milAddBtn" onclick="window.MilitaryModule._openUploadForm()">
            <i class="fa-solid fa-plus"></i>
          </button>` : ""}
        </div>
        <div class="mil-sheet-body-wrap">
          <div class="mil-toolbar">
            <div class="mil-search-box">
              <i class="fa-solid fa-magnifying-glass"></i>
              <input type="text" id="milSearchInp" placeholder="ابحث في المواد..." oninput="window.MilitaryModule._onSearch(this.value)">
            </div>
            <div class="mil-chips" id="milChips">
              <button class="mil-chip active" data-f="all" onclick="window.MilitaryModule._onFilter(this,'all')">الكل</button>
              <button class="mil-chip" data-f="video" onclick="window.MilitaryModule._onFilter(this,'video')"><i class="fa-solid fa-video"></i> فيديو</button>
              <button class="mil-chip" data-f="pdf" onclick="window.MilitaryModule._onFilter(this,'pdf')"><i class="fa-solid fa-file-pdf"></i> PDF</button>
              <button class="mil-chip" data-f="audio" onclick="window.MilitaryModule._onFilter(this,'audio')"><i class="fa-solid fa-headphones"></i> صوتي</button>
            </div>
          </div>
          <div class="mil-sheet-body" id="milBody">
            <div class="mil-loading-state">
              <div class="mil-spinner"></div>
              <span class="mil-loading-text">جارِ التحميل...</span>
            </div>
          </div>
        </div>`;

    // بريق بدل أيقونة الدرع — محاولة اختيارية، لو Mascot مش محمّل
    // الشاشة فضلت شغالة عادي (بدون بريق) من غير أي كسر
    try {
      var _milTitleSlot = root.querySelector(".mascot-mil-title-slot");
      if (_milTitleSlot && window.Mascot) {
        window.Mascot.show({ mood: "salute", size: "md", container: _milTitleSlot, decorative: true });
      }
    } catch (e) { console.error("[Military] تعذّر عرض بريق في العنوان:", e); }
  }

  window.MilitaryModule._onSearch = function (val) {
    _curSearch = (val || "").trim().toLowerCase();
    _renderList();
  };
  window.MilitaryModule._onFilter = function (btn, f) {
    _curFilter = f;
    document.querySelectorAll("#milChips .mil-chip").forEach(c => c.classList.toggle("active", c === btn));
    _renderList();
  };

  /* ─────────────────────────────────────────
     عرض القائمة
     ▸ المستخدم العادي: فتح/تحميل/بحث/تصفح فقط
     ▸ المالك فقط: رفع/تعديل/حذف/تثبيت/إعادة ترتيب
     ▸ الوسائط لا تُشغَّل إلا عند الضغط عليها (زر "تشغيل"/"عرض PDF")
  ───────────────────────────────────────── */
  function _renderList() {
    const body = document.getElementById("milBody");
    if (!body) return;
    const uploadCardOpen = document.getElementById("milUploadCard");
    const uploadHTML = uploadCardOpen ? uploadCardOpen.outerHTML : "";

    const sorted = _sortMaterials(_materials);
    let items = sorted;
    if (_curFilter !== "all") items = items.filter(m => m.type === _curFilter);
    if (_curSearch) items = items.filter(m =>
      (m.title || m.fileName || "").toLowerCase().includes(_curSearch) ||
      (m.description || "").toLowerCase().includes(_curSearch)
    );

    if (!items.length) {
      body.innerHTML = uploadHTML + `
        <div class="mil-empty-state">
          <div class="mil-empty-icon"><i class="fa-solid fa-shield-halved"></i></div>
          <div class="mil-empty-title">${_materials.length ? "لا توجد نتائج مطابقة" : "لا توجد مواد بعد"}</div>
          <div class="mil-empty-sub">${!_materials.length && _isOwnerUser() ? "اضغط زر + لإضافة أول مادة" : ""}</div>
        </div>`;
      return;
    }

    const isOwner = _isOwnerUser();
    // إعادة الترتيب اليدوي مسموحة فقط في العرض الكامل بدون فلترة/بحث (لتفادي التباس التجاور)
    const canReorder = isOwner && _curFilter === "all" && !_curSearch;

    body.innerHTML = uploadHTML + items.map((m, idx) => `
      <div class="mil-card${m.pinnedAt ? " pinned" : ""}" id="mil-card-${m.id}">
        ${m.pinnedAt ? `<div class="mil-pin-badge"><i class="fa-solid fa-thumbtack"></i> مثبَّتة</div>` : ""}
        <div class="mil-card-row">
          <div class="mil-card-icon"><i class="${_typeIcon(m.type)}"></i></div>
          <div class="mil-card-info">
            <div class="mil-card-title">${_esc(m.title || m.fileName || "مادة")}</div>
            <div class="mil-card-meta">${_typeLabel(m.type)}${m.size ? " · " + _fmtSize(m.size) : ""}</div>
            ${m.description ? `<div class="mil-card-desc">${_esc(m.description)}</div>` : ""}
          </div>
        </div>

        <div class="mil-card-player" id="mil-player-${m.id}">
          <button class="mil-play-btn" onclick="window.MilitaryModule._openPlayer('${m.id}')">
            <i class="fa-solid fa-play"></i> ${m.type === "pdf" ? "فتح المستند" : "تشغيل"}
          </button>
        </div>

        <div class="mil-card-actions">
          <a class="mil-icon-btn" href="${_safeUrl(m.url)}" title="تحميل"><i class="fa-solid fa-download"></i></a>
          ${isOwner ? `
            <button class="mil-icon-btn" onclick="window.MilitaryModule._togglePin('${m.id}')" title="${m.pinnedAt ? "إلغاء التثبيت" : "تثبيت"}"><i class="fa-solid fa-thumbtack"></i></button>
            <button class="mil-icon-btn" onclick="window.MilitaryModule._openEditForm('${m.id}')" title="تعديل"><i class="fa-solid fa-pen"></i></button>
            ${canReorder ? `
            <button class="mil-icon-btn" onclick="window.MilitaryModule._moveItem('${m.id}','up')" title="تحريك لأعلى" ${idx === 0 ? "disabled" : ""}><i class="fa-solid fa-arrow-up"></i></button>
            <button class="mil-icon-btn" onclick="window.MilitaryModule._moveItem('${m.id}','down')" title="تحريك لأسفل" ${idx === items.length - 1 ? "disabled" : ""}><i class="fa-solid fa-arrow-down"></i></button>
            ` : ""}
            <button class="mil-icon-btn mil-danger" onclick="window.MilitaryModule._delete('${m.id}')" title="حذف"><i class="fa-solid fa-trash"></i></button>
          ` : ""}
        </div>
      </div>
    `).join("");
  }

  /* ─────────────────────────────────────────
     تشغيل/عرض المادة داخل الموقع فقط عند الضغط (وليس تلقائيًا للجميع)
  ───────────────────────────────────────── */
  window.MilitaryModule._openPlayer = function (id) {
    const m = _materials.find(x => x.id === id);
    const holder = document.getElementById(`mil-player-${id}`);
    if (!m || !holder) return;
    if (m.type === "video") {
      holder.innerHTML = `<video class="mil-inline-media" controls autoplay src="${_safeUrl(m.url)}"></video>`;
    } else if (m.type === "audio") {
      holder.innerHTML = `<audio class="mil-inline-audio" controls autoplay src="${_safeUrl(m.url)}"></audio>`;
    } else if (m.type === "pdf") {
      holder.innerHTML = `<iframe class="mil-inline-pdf" src="${_safeUrl(m.url)}"></iframe>`;
    } else {
      window.open(m.url, "_blank", "noopener");
    }
  };

  /* ─────────────────────────────────────────
     نموذج الرفع (المالك فقط)
  ───────────────────────────────────────── */
  window.MilitaryModule._openUploadForm = function () {
    if (!_isOwnerUser()) return;
    if (document.getElementById("milUploadCard")) return;
    const body = document.getElementById("milBody");
    if (!body) return;
    body.insertAdjacentHTML("afterbegin", `
      <div class="mil-upload-card" id="milUploadCard">
        <div class="mil-upload-title"><i class="fa-solid fa-cloud-arrow-up"></i> إضافة مادة جديدة</div>
        <input type="text" id="milTitleInp" class="mil-input" placeholder="عنوان المادة (اختياري)">
        <textarea id="milDescInp" class="mil-input mil-textarea" placeholder="وصف مختصر (اختياري)" rows="2"></textarea>
        <label class="mil-file-label">
          <i class="fa-solid fa-paperclip"></i>
          <span id="milFileLabelText">اختر ملفًا (فيديو / PDF / صوت / أي ملف)</span>
          <input type="file" id="milFileInp" class="mil-file-inp-hidden">
        </label>
        <div class="mil-progress" id="milProgress" style="display:none">
          <div class="mil-progress-bar" id="milProgressBar"></div>
        </div>
        <div class="mil-upload-actions">
          <button class="mil-btn-primary" id="milSubmitBtn" onclick="window.MilitaryModule._submitUpload()">رفع</button>
          <button class="mil-btn-cancel" onclick="document.getElementById('milUploadCard').remove()">إلغاء</button>
        </div>
      </div>`);
    const fileInp = document.getElementById("milFileInp");
    const labelText = document.getElementById("milFileLabelText");
    if (fileInp && labelText) {
      fileInp.addEventListener("change", () => {
        labelText.textContent = fileInp.files[0] ? fileInp.files[0].name : "اختر ملفًا (فيديو / PDF / صوت / أي ملف)";
      });
    }
  };

  window.MilitaryModule._submitUpload = async function () {
    if (!_isOwnerUser()) return;
    const fileInp   = document.getElementById("milFileInp");
    const titleInp  = document.getElementById("milTitleInp");
    const descInp   = document.getElementById("milDescInp");
    const submitBtn = document.getElementById("milSubmitBtn");
    const file = fileInp && fileInp.files[0];
    if (!file) { window.toast?.("اختر ملفًا أولاً", "error"); return; }

    const progWrap = document.getElementById("milProgress");
    const progBar  = document.getElementById("milProgressBar");
    if (progWrap) progWrap.style.display = "block";
    if (submitBtn) submitBtn.disabled = true;

    try {
      const cloudData = await _uploadWithProgress(file, pct => { if (progBar) progBar.style.width = pct + "%"; });
      await window.MilitarySQL.create({
        title:        (titleInp && titleInp.value.trim()) || file.name,
        description:  (descInp && descInp.value.trim()) || "",
        type:         _detectType(file),
        url:          cloudData.secure_url,
        fileName:     file.name,
        mimeType:     file.type || "",
        size:         file.size || 0,
        sortOrder:    Date.now(),
        pinned:       false,
        // نُخزّن هذين الحقلين الآن (لا يُستخدَمان بعد) تجهيزًا لأي حذف فعلي من Cloudinary
        // مستقبلًا عبر Cloud Function — لأن حذف الملف الفعلي يتطلب API secret لا يجوز
        // وضعه في كود العميل (انظر ملاحظة الأمان في التقرير)
        cloudPublicId:     cloudData.public_id || "",
        cloudResourceType: cloudData.resource_type || ""
      });
      window.toast?.("تمت الإضافة بنجاح ✓");
      document.getElementById("milUploadCard")?.remove();
    } catch (e) {
      window.toast?.("تعذر رفع الملف. قد يكون السبب حدود حساب Cloudinary أو إعدادات الحساب أو نوع الملف.", "error");
      if (submitBtn) submitBtn.disabled = false;
      if (progWrap) progWrap.style.display = "none";
    }
  };

  /* ─────────────────────────────────────────
     تعديل الاسم/الوصف (المالك فقط)
  ───────────────────────────────────────── */
  window.MilitaryModule._openEditForm = function (id) {
    if (!_isOwnerUser()) return;
    const m = _materials.find(x => x.id === id);
    const card = document.getElementById(`mil-card-${id}`);
    if (!m || !card || document.getElementById(`mil-edit-${id}`)) return;
    card.insertAdjacentHTML("beforeend", `
      <div class="mil-upload-card mil-edit-card" id="mil-edit-${id}">
        <div class="mil-upload-title"><i class="fa-solid fa-pen"></i> تعديل المادة</div>
        <input type="text" id="mil-edit-title-${id}" class="mil-input" placeholder="عنوان المادة" value="${_esc(m.title || "")}">
        <textarea id="mil-edit-desc-${id}" class="mil-input mil-textarea" placeholder="وصف مختصر" rows="2">${_esc(m.description || "")}</textarea>
        <div class="mil-upload-actions">
          <button class="mil-btn-primary" onclick="window.MilitaryModule._saveEdit('${id}')">حفظ</button>
          <button class="mil-btn-cancel" onclick="document.getElementById('mil-edit-${id}').remove()">إلغاء</button>
        </div>
      </div>`);
  };

  window.MilitaryModule._saveEdit = async function (id) {
    if (!_isOwnerUser()) return;
    const titleInp = document.getElementById(`mil-edit-title-${id}`);
    const descInp  = document.getElementById(`mil-edit-desc-${id}`);
    const newTitle = (titleInp && titleInp.value.trim()) || "";
    if (!newTitle) { window.toast?.("العنوان مطلوب", "error"); return; }
    try {
      await window.MilitarySQL.update(id, _sqlData(id, { title: newTitle, description: (descInp && descInp.value.trim()) || "" }), _revOf(id));
      window.toast?.("تم الحفظ ✓");
      document.getElementById(`mil-edit-${id}`)?.remove();
    } catch (e) {
      window.toast?.("فشل الحفظ", "error");
    }
  };

  /* ─────────────────────────────────────────
     تثبيت (المالك فقط)
  ───────────────────────────────────────── */
  window.MilitaryModule._togglePin = async function (id) {
    if (!_isOwnerUser()) return;
    const m = _materials.find(x => x.id === id);
    if (!m) return;
    try {
      await window.MilitarySQL.update(id, _sqlData(id, { pinned: !m.pinnedAt }), _revOf(id));
      window.toast?.(m.pinnedAt ? "تم إلغاء التثبيت" : "تم التثبيت");
    } catch (e) {
      window.toast?.("فشل التنفيذ", "error");
    }
  };

  /* ─────────────────────────────────────────
     إعادة الترتيب اليدوي (المالك فقط) — تبديل sortOrder مع العنصر المجاور
  ───────────────────────────────────────── */
  window.MilitaryModule._moveItem = async function (id, dir) {
    if (!_isOwnerUser()) return;
    const sorted = _sortMaterials(_materials);
    const i = sorted.findIndex(x => x.id === id);
    const j = dir === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= sorted.length) return;
    const a = sorted[i], b = sorted[j];
    try {
      const aOrder = a.sortOrder || 0, bOrder = b.sortOrder || 0;
      if (aOrder === bOrder) { window.toast?.("فشل تغيير الترتيب", "error"); return; }
      await window.MilitarySQL.update(a.id, _sqlData(a.id, { sortOrder: bOrder }), _revOf(a.id));
      await window.MilitarySQL.update(b.id, _sqlData(b.id, { sortOrder: aOrder }), _revOf(b.id));
    } catch (e) {
      window.toast?.("فشل تغيير الترتيب", "error");
    }
  };

  /* ─────────────────────────────────────────
     حذف (المالك فقط)
  ───────────────────────────────────────── */
  window.MilitaryModule._delete = async function (id) {
    if (!_isOwnerUser()) return;
    const _mt = (_materials.find(x => x.id === id) || {}).title || "بدون عنوان";
    const ok = window.confirmDelete
      ? await window.confirmDelete("المادة «" + _mt + "» من القائمة (الملف نفسه يبقى محفوظًا على Cloudinary)")
      : window.confirm("حذف هذه المادة من القائمة نهائيًا؟");
    if (!ok) return;
    try {
      await window.MilitarySQL.remove(id, _revOf(id));
      window.toast?.("تم الحذف من القائمة");
    } catch (e) {
      window.toast?.("فشل الحذف", "error");
    }
  };

  /* ─────────────────────────────────────────
     فتح/إغلاق — نفس نمط GradesModule.open/close تمامًا
     (يمنحها دعم زر الرجوع تلقائيًا عبر _MODAL_REGISTRY في back-nav.js)
  ───────────────────────────────────────── */
  window.MilitaryModule.open = function () {
    /* الخدمة العسكرية = صفحة مستقلة جوه المنتدى زي «الحضور والغياب» */
    if (!window.SectionShell || !window.SectionShell.open("tab-military-content", "military-app-root")) return;
    window._navPush?.("forum:tab-military-content", function () { window.MilitaryModule.close(); });
    _buildShell();
    _startListener();
  };

  window.MilitaryModule.close = function () {
    if (_unsub) { _unsub(); _unsub = null; }
    window.SectionShell && window.SectionShell.close("tab-military-content", "military-app-root");
  };

})();
