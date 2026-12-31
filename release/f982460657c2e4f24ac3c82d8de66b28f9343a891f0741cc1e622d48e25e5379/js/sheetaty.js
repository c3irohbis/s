/**
 * ══════════════════════════════════════════
 *   شيتاتي — World-scoped: مواد وشيتات لكل عالم (worldId)
 *   الأدمن/الأونر: نفس واجهة المستخدم العادي + أدوات إدارة إضافية فقط.
 *
 *   ▸ المصادر:
 *       subjects/{subjectId}
 *         { id, worldId, name, code, status: active|archived,
 *           sheetsCount, createdAt, archivedAt, createdBy }
 *       sheets/{sheetId}
 *         { id, subjectId, worldId, order, page, dueDate, note, image,
 *           createdAt, createdBy }
 *       users/{uid}/sheetCompletions/{sheetId}
 *         { sheetId, subjectId, completed, completedAt }
 *
 *   ▸ World Isolation: activeWorldContext() هو المصدر الوحيد للعالم
 *     للجميع (بما فيهم الأونر) — نفس نمط js/study-schedule.js بالظبط.
 *   ▸ الصور: uploadToCloudinaryWithProgress() من js/upload-engine.js
 *     كما هي، بدون أي تعديل.
 *   ▸ ترقيم الشيتات: runTransaction حقيقي (قراءة sheetsCount + كتابة
 *     الشيت + تحديث العدّاد في نفس الـ Transaction) — لا إعادة ترقيم
 *     بعد الحذف، ولا Cloud Function لتنظيف completions اليتيمة (مقبول).
 *   ▸ إحصائيات كل مادة (المجموع/أنجزت/متبقي) بتتحسب محليًا من قراءة
 *     حالات إنجاز شيتات المادة المفتوحة فقط، حسب معرّفاتها.
 * ══════════════════════════════════════════
 */

(function () {
  "use strict";
  if (window.__sheetatyModuleLoaded) return;
  window.__sheetatyModuleLoaded = true;

  const _FB = "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
  const COL_SUBJECTS = "subjects";
  const COL_SHEETS = "sheets";

  const _sql=()=>window.__BLISS_SHEETS_MODE!=='firebase';
  async function _fs() {
    if(_sql())throw Error('Sheets SQL adapter unavailable');
    if (!window.db) throw new Error("Firebase غير متاح");
    return { db: window.db, ...(await import(_FB)) };
  }
  function _esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function _isAdmin() { return !!(window.isAdmin && window.isAdmin()); }
  function _uid() { return window.currentUser?.uid || (window.auth && window.auth.currentUser && window.auth.currentUser.uid) || ""; }
  function _worldId() { return (typeof window.activeWorldContext === "function") ? window.activeWorldContext() : null; }
  function _fmtDate(ts) {
    try {
      const d = ts && ts.toDate ? ts.toDate() : (ts ? new Date(ts) : null);
      if (!d) return "";
      return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
    } catch (e) { return ""; }
  }

  /* ─────────────────────────────────────────
     الحالة
  ───────────────────────────────────────── */
  let _view = "home";        // home | subject | subjectForm | sheetForm
  let _tab = "active";       // active | archive  (داخل home)
  let _subjects = [];        // كل مواد العالم (نشطة ومؤرشفة)
  let _sheets = [];          // شيتات المادة المفتوحة حاليًا
  let _completions = {};     // sheetId -> {completed, completedAt}
  let _knownCompletionIds = new Set();
  let _subjectGeneration = 0;
  let _completionsUid = null; // الحساب اللي _completions اتحمّلت له كاملة بنجاح (null = غير محمّلة → لازم قراءة)
  let _loaded = false;
  let _loadedUid = null;      // الحساب اللي اتحمّلت بياناته آخر مرة — لحماية تبديل الحساب/الـWorld
  let _currentSubjectId = null;
  let _draftSubject = null;  // {id?, name, code}
  let _draftSheet = null;    // {id?, page, dueDate, note, image, _file}
  let _busy = false;

  let _bariqSheetSnapshot = null;
  // Memory-only read view for Bariq. Never loads a subject or completion record.
  window.BariqLoadedSheets = function () {
    const uid=_uid(), world=_worldId();
    if (!_loaded || !uid || _loadedUid!==uid || !_subjects.length || _subjects.some(s=>s.worldId!==world)) return null;
    const snap=_bariqSheetSnapshot;
    if (!snap || snap.uid!==uid || snap.world!==world) return null;
    return {world,at:snap.at,partial:true,subject:snap.subject,rows:snap.rows.map(x=>({...x}))};
  };
  function _root() { return document.getElementById("sheetaty-app-root"); }
  function _body() { return document.getElementById("shtBody"); }

  function _buildShell() {
    const root = _root();
    if (!root) return;
    root.innerHTML = `
      <div class="sht-overlay" onclick="window.SheetatyModule._back()"></div>
      <div class="sht-sheet">
        <div class="sht-header">
          <button class="sht-back-btn" onclick="window.SheetatyModule._back()"><i class="fa-solid fa-arrow-right"></i> رجوع</button>
          <div class="sht-title"><i class="fa-solid fa-list-check"></i> <span id="shtTitleText">شيتاتي</span></div>
          <span id="shtHeaderAction"></span>
        </div>
        <div class="sht-body" id="shtBody"><div class="sht-loading"><div class="sht-spin"></div></div></div>
      </div>`;
  }
  function _setTitle(t) { const el = document.getElementById("shtTitleText"); if (el) el.textContent = t; }
  function _setHeaderAction(html) { const el = document.getElementById("shtHeaderAction"); if (el) el.innerHTML = html || ""; }

  /* ─────────────────────────────────────────
     تحميل بيانات المواد
  ───────────────────────────────────────── */
  async function _load() {
    const body = _body();
    if (body&&!(_sql()&&_loaded)) body.innerHTML = `<div class="sht-loading"><div class="sht-spin"></div></div>`;
    const uid=_uid(),wid0=_worldId(),generation=++_subjectGeneration;
    try {
      if(_sql()){
        if(!window.SheetsStore)throw Error('sheets-unavailable');const result=await SheetsStore.list(null);
        if(uid!==_uid()||wid0!==_worldId()||generation!==_subjectGeneration)return;
        _subjects=result.rows;_loaded=true;_loadedUid=uid;_renderHome();void SheetsStore.read(result.ticket).then(()=>window.SheetsBadge?.refresh()).catch(()=>{});return;
      }
      const { db, collection, getDocs, query, where } = await _fs();
      const wid = _worldId();
      const snap = await getDocs(query(collection(db, COL_SUBJECTS), where("worldId", "==", wid)));
      if(uid!==_uid()||wid0!==_worldId()||generation!==_subjectGeneration)return;
      _subjects = [];
      snap.forEach((d) => { const data = d.data(); if (wid && data.worldId === wid) _subjects.push({ id: d.id, ...data }); });
      _loaded = true;
      _loadedUid = _uid();
      _renderHome();
    } catch (e) {
      if(uid!==_uid()||wid0!==_worldId()||generation!==_subjectGeneration)return;
      if(_sql()&&_loaded){window.toast?.("تعذّر تحديث شيتاتي","error");return;}
      if (body) body.innerHTML = `<div class="sht-empty"><div class="sht-empty-title">تعذّر تحميل شيتاتي</div></div>`;
    }
  }

  /* ─────────────────────────────────────────
     الرئيسية: شبكة المواد (نشطة/أرشيف)
  ───────────────────────────────────────── */
  function _renderHome() {
    _view = "home"; _draftSubject = null; _draftSheet = null;
    _setTitle("شيتاتي");
    const admin = _isAdmin();
    _setHeaderAction(admin ? `<button class="sht-add-btn" onclick="window.SheetatyModule._newSubject()"><i class="fa-solid fa-plus"></i></button>` : "");
    const body = _body();
    if (!body) return;

    const list = _subjects.filter((s) => (_tab === "archive" ? s.status === "archived" : s.status !== "archived"));

    body.innerHTML = `
      <div class="sht-tabs">
        <button class="sht-tab ${_tab === "active" ? "on" : ""}" onclick="window.SheetatyModule._setTab('active')">المواد الحالية</button>
        <button class="sht-tab ${_tab === "archive" ? "on" : ""}" onclick="window.SheetatyModule._setTab('archive')">الأرشيف</button>
      </div>
      ${!list.length ? `
        <div class="sht-empty">
          <div class="sht-empty-icon"><i class="fa-solid fa-book-bookmark"></i></div>
          <div class="sht-empty-title">${_tab === "archive" ? "لا توجد مواد مؤرشفة" : (admin ? "لسه مفيش مواد مضافة" : "لا توجد مواد متاحة حاليًا")}</div>
          ${admin && _tab === "active" ? `<button class="sht-btn-primary" onclick="window.SheetatyModule._newSubject()"><i class="fa-solid fa-plus"></i> إضافة مادة</button>` : ""}
        </div>` : `
        <div class="sht-subjects-grid">
          ${list.map((s) => `
            <div class="sht-subject-card" onclick="window.SheetatyModule._openSubject('${s.id}')">
              <div class="sht-subject-name">${_esc(s.name)}</div>
              <div class="sht-subject-meta">كود المادة: ${_esc(s.code)}</div>
              <div class="sht-subject-count"><i class="fa-solid fa-file-lines"></i> ${_num(s.activeSheetsCount)} شيت</div>
            </div>`).join("")}
        </div>`}
    `;
  }
  function _num(v) { const n = Number(v); return isFinite(n) ? n : 0; }

  window.SheetatyModule = window.SheetatyModule || {};
  window.SheetatyModule._setTab = function (t) { _tab = t; _renderHome(); };

  /* ─────────────────────────────────────────
     فتح مادة: تحميل الشيتات + إنجاز المستخدم
  ───────────────────────────────────────── */
  async function _loadCompletionIds(fns, uid, ids) {
    const {db,collection,getDocs,query,where,documentId} = fns;
    const results = [];
    for (let i=0;i<ids.length;i+=30) {
      const batch = ids.slice(i,i+30);
      const snap = await getDocs(query(collection(db, `users/${uid}/sheetCompletions`), where(documentId(), "in", batch)));
      results.push({ids:batch,snap});
    }
    return results;
  }
  window.SheetatyModule._openSubject = async function (subjectId) {
    const generation = ++_subjectGeneration, uid = _uid(), world = _worldId();
    const current = () => generation === _subjectGeneration && uid === _uid() && world === _worldId() && _currentSubjectId === subjectId;
    _bariqSheetSnapshot = null;
    _currentSubjectId = subjectId; _view = "subject";
    const subj = _subjects.find(s=>s.id===subjectId);
    _setTitle(subj ? subj.name : "المادة");
    const body = _body();
    if (body) body.innerHTML = `<div class="sht-loading"><div class="sht-spin"></div></div>`;
    try {
      if (!uid || !world || !subj || subj.worldId !== world) throw new Error("Invalid subject context");
      if(_sql()){
        const result=await SheetsStore.list(subjectId);if(!current())return;
        if(result.subject){const n=_subjects.findIndex(x=>x.id===subjectId);if(n>=0)_subjects[n]=result.subject;}
        _sheets=result.rows;_completions={};_knownCompletionIds.clear();_completionsUid=uid;
        for(const sh of _sheets){_completions[sh.id]={completed:sh.completed,completedAt:sh.completed_at};_knownCompletionIds.add(sh.id)}
        _bariqSheetSnapshot={uid,world,at:Date.now(),subject:subj.name,rows:_sheets.map(sh=>({subject:subj.name,page:String(sh.page||''),due:String(sh.dueDate||''),note:String(sh.note||''),done:!!sh.completed}))};
        _renderSubject();return;
      }
      const fns = await _fs();
      const {db,collection,getDocs,query,where,orderBy} = fns;
      const sheetsSnap = await getDocs(query(collection(db, COL_SHEETS), where("subjectId", "==", subjectId), where("worldId", "==", world), orderBy("order")));
      if (!current()) return;
      const sheets = sheetsSnap.docs.map(d=>({id:d.id,...d.data()}));
      if (_completionsUid !== uid) {
        _completions = {}; _knownCompletionIds.clear(); _completionsUid = uid;
      }
      const ids = sheets.map(sh=>sh.id).filter(id=>!_knownCompletionIds.has(id));
      const results = await _loadCompletionIds(fns,uid,ids);
      if (!current()) return;
      results.forEach(({ids,snap})=>{
        ids.forEach(id=>{delete _completions[id];if(!snap.metadata?.fromCache)_knownCompletionIds.add(id);});
        snap.forEach(d=>{_completions[d.id]=d.data();});
      });
      _sheets = sheets;
      _bariqSheetSnapshot = {uid,world,at:Date.now(),subject:subj.name,rows:sheets.map(s=>({
        subject:subj.name,page:String(s.page||''),due:String(s.dueDate||''),note:String(s.note||''),
        done:_knownCompletionIds.has(s.id)?!!_completions[s.id]?.completed:null
      }))};
      _renderSubject();
    } catch(e) {
      if (current() && body) body.innerHTML = `<div class="sht-empty"><div class="sht-empty-title">تعذّر تحميل شيتات المادة</div></div>`;
    }
  };

  function _renderSubject() {
    _view = "subject";
    const subj = _subjects.find((s) => s.id === _currentSubjectId);
    if (!subj) { _renderHome(); return; }
    const admin = _isAdmin();
    const archived = subj.status === "archived";
    _setTitle(subj.name);
    _setHeaderAction(admin ? `
      <div class="sht-subject-actions">
        <button class="sht-mini-btn" title="تعديل المادة" onclick="window.SheetatyModule._editSubject('${subj.id}')"><i class="fa-solid fa-pen"></i></button>
        <button class="sht-mini-btn" title="${archived ? "إعادة فتح" : "أرشفة"}" onclick="window.SheetatyModule._${archived ? "confirmReopen" : "confirmArchive"}('${subj.id}')"><i class="fa-solid ${archived ? "fa-box-open" : "fa-box-archive"}"></i></button>
      </div>` : "");

    const total = _sheets.length;
    const done = _sheets.filter((sh) => _completions[sh.id] && _completions[sh.id].completed).length;
    const remaining = total - done;

    const body = _body();
    if (!body) return;
    body.innerHTML = `
      <div class="sht-subject-head">
        <div class="sht-subject-head-title">${_esc(subj.name)}${archived ? `<span class="sht-archived-badge">مؤرشفة</span>` : ""}</div>
        <div class="sht-subject-head-sub">كود المادة: ${_esc(subj.code)}</div>
      </div>
      <div class="sht-stats">
        <div class="sht-stat"><div class="sht-stat-num">${total}</div><div class="sht-stat-label">المجموع</div></div>
        <div class="sht-stat sht-stat-done"><div class="sht-stat-num">${done}</div><div class="sht-stat-label">أنجزت</div></div>
        <div class="sht-stat sht-stat-remaining"><div class="sht-stat-num">${remaining}</div><div class="sht-stat-label">متبقي</div></div>
      </div>
      ${admin && !archived ? `<button class="sht-btn-primary sht-add-sheet-btn" onclick="window.SheetatyModule._newSheet()"><i class="fa-solid fa-plus"></i> إضافة شيت</button>` : ""}
      ${!_sheets.length ? `
        <div class="sht-empty">
          <div class="sht-empty-icon"><i class="fa-solid fa-file-circle-plus"></i></div>
          <div class="sht-empty-title">لسه مفيش شيتات في المادة دي</div>
        </div>` : `
        <div class="sht-sheets-list">
          ${_sheets.map((sh, i) => _renderSheetCard(sh, i + 1, admin, archived)).join("")}
        </div>`}
    `;
  }

  function _renderSheetCard(sh, idx, admin, archived) {
    const comp = _completions[sh.id];
    const done = !!(comp && comp.completed);
    return `
      <div class="sht-sheet-card ${done ? "sht-done" : ""}">
        <div class="sht-sheet-main" onclick="${sh.image ? `window.open('${sh.image}','_blank')` : ""}">
          <div class="sht-sheet-title">شيت رقم ${idx}</div>
          <div class="sht-sheet-line">صفحة ${_esc(sh.page)}</div>
          <div class="sht-sheet-line">التسليم: ${_esc(_fmtDate(sh.dueDate))}</div>
          ${sh.note ? `<div class="sht-sheet-note">ملاحظة: ${_esc(sh.note)}</div>` : ""}
          ${sh.image ? `<div class="sht-sheet-img-hint"><i class="fa-solid fa-image"></i> فتح صورة الشيت</div>` : ""}
        </div>
        <div class="sht-sheet-side">
          <button class="sht-check ${done ? "on" : ""}" title="اتعمل" onclick="window.SheetatyModule._toggleDone('${sh.id}','${sh.subjectId}')">
            <i class="${done ? "fa-solid fa-square-check" : "fa-regular fa-square"}"></i><span>اتعمل</span>
          </button>
          ${admin ? `
            <div class="sht-sheet-admin-actions">
              <button class="sht-mini-btn" title="تعديل" onclick="window.SheetatyModule._editSheet('${sh.id}')"><i class="fa-solid fa-pen"></i></button>
              <button class="sht-mini-btn sht-danger" title="حذف" onclick="window.SheetatyModule._deleteSheet('${sh.id}')"><i class="fa-solid fa-trash"></i></button>
            </div>` : ""}
        </div>
      </div>`;
  }

  /* ─────────────────────────────────────────
     اتعمل / إلغاء اتعمل — شخصي لكل مستخدم
  ───────────────────────────────────────── */
  const _completionBusy=new Set();
  window.SheetatyModule._toggleDone = async function (sheetId, subjectId) {
    const uid = _uid(),world=_worldId(),generation=_subjectGeneration;
    if (!uid||_completionBusy.has(sheetId)) return;
    _completionBusy.add(sheetId);
    const wasDone = !!(_completions[sheetId] && _completions[sheetId].completed);
    _completions[sheetId] = { sheetId, subjectId, completed: !wasDone, completedAt: !wasDone ? new Date() : null };
    _renderSubject(); // optimistic
    try {
      if(_sql()){await SheetsStore.complete(sheetId,!wasDone);if(uid===_uid()&&world===_worldId()&&generation===_subjectGeneration&&_bariqSheetSnapshot){const sh=_sheets.find(x=>x.id===sheetId),n=_sheets.indexOf(sh);if(n>=0&&_bariqSheetSnapshot.rows[n])_bariqSheetSnapshot.rows[n].done=!wasDone;}return;}
      const { db, doc, setDoc, serverTimestamp } = await _fs();
      await setDoc(doc(db, `users/${uid}/sheetCompletions`, sheetId), {
        sheetId, subjectId,
        completed: !wasDone,
        completedAt: !wasDone ? serverTimestamp() : null,
      }, { merge: true });
    } catch (e) {
      if (uid !== _uid()||world!==_worldId()||generation!==_subjectGeneration) return;
      // تراجع عند الفشل
      _completions[sheetId] = { sheetId, subjectId, completed: wasDone, completedAt: wasDone ? new Date() : null };
      _renderSubject();
    }finally{_completionBusy.delete(sheetId);}
  };

  /* ─────────────────────────────────────────
     نموذج مادة (إضافة/تعديل) — أدمن فقط
  ───────────────────────────────────────── */
  window.SheetatyModule._newSubject = function () {
    if (!_isAdmin()) return;
    _draftSubject = { name: "", code: "" };
    _renderSubjectForm();
  };
  window.SheetatyModule._editSubject = function (id) {
    if (!_isAdmin()) return;
    const s = _subjects.find((x) => x.id === id);
    if (!s) return;
    _draftSubject = { id: s.id, name: s.name, code: s.code };
    _renderSubjectForm();
  };
  function _renderSubjectForm() {
    _view = "subjectForm";
    _setTitle(_draftSubject.id ? "تعديل مادة" : "إضافة مادة");
    _setHeaderAction("");
    const body = _body();
    if (!body) return;
    body.innerHTML = `
      <div class="sht-form">
        <label class="sht-label">اسم المادة</label>
        <input class="sht-input" id="shtFName" value="${_esc(_draftSubject.name)}" oninput="window.SheetatyModule._setSubjField('name', this.value)">
        <label class="sht-label">كود المادة</label>
        <input class="sht-input" id="shtFCode" value="${_esc(_draftSubject.code)}" oninput="window.SheetatyModule._setSubjField('code', this.value)">
        <div class="sht-form-actions">
          <button class="sht-btn-primary" onclick="window.SheetatyModule._saveSubject()"><i class="fa-solid fa-floppy-disk"></i> حفظ المادة</button>
          <button class="sht-btn-cancel" onclick="window.SheetatyModule._cancelForm()">إلغاء</button>
        </div>
      </div>`;
  }
  window.SheetatyModule._setSubjField = function (k, v) { if (_draftSubject) {if(_draftSubject[k]!==v)delete _draftSubject._request;_draftSubject[k] = v;} };
  window.SheetatyModule._cancelForm = function () {
    if (_currentSubjectId && _sheets) _renderSubject(); else _renderHome();
  };
  window.SheetatyModule._saveSubject = async function () {
    if (_busy || !_draftSubject) return;
    const name = (_draftSubject.name || "").trim();
    const code = (_draftSubject.code || "").trim();
    if (!name) return;
    _busy = true;
    try {
      if(_sql()){
        const draft=_draftSubject,uid=_uid(),world=_worldId();draft._id=draft._id||crypto.randomUUID();draft._request=draft._request||crypto.randomUUID();
        const old=draft.id?_subjects.find(x=>x.id===draft.id):null;
        await SheetsStore.mutate('subject',draft.id?'update':'create',draft.id||draft._id,{name,code},old?.revision,draft._request);
        if(uid!==_uid()||world!==_worldId())return;await _load();if(draft.id)await SheetatyModule._openSubject(draft.id);return;
      }
      const { db, doc, addDoc, updateDoc, collection, serverTimestamp } = await _fs();
      if (_draftSubject.id) {
        await updateDoc(doc(db, COL_SUBJECTS, _draftSubject.id), { name, code });
        const local = _subjects.find((s) => s.id === _draftSubject.id);
        if (local) { local.name = name; local.code = code; }
        await _load();
        window.SheetatyModule._openSubject(_draftSubject.id);
      } else {
        const wid = _worldId();
        await addDoc(collection(db, COL_SUBJECTS), {
          worldId: wid, name, code, status: "active", sheetsCount: 0, activeSheetsCount: 0,
          createdAt: serverTimestamp(), archivedAt: null, createdBy: _uid(),
        });
        await _load();
      }
    } catch (e) {
      // يفضل في الفورم لو فشل الحفظ
      console.error("[Sheetaty] saveSubject failed:", e);
      window.toast?.("تعذّر حفظ المادة: " + ((e && (e.code || e.message)) || "خطأ غير معروف"), "error");
    } finally { _busy = false; }
  };

  /* ─────────────────────────────────────────
     نموذج شيت (إضافة/تعديل) — أدمن فقط
  ───────────────────────────────────────── */
  window.SheetatyModule._newSheet = function () {
    if (!_isAdmin() || !_currentSubjectId) return;
    _draftSheet = { page: "", dueDate: "", note: "", image: null };
    _renderSheetForm();
  };
  window.SheetatyModule._editSheet = function (id) {
    if (!_isAdmin()) return;
    const sh = _sheets.find((x) => x.id === id);
    if (!sh) return;
    let dd = "";
    try { const d = sh.dueDate && sh.dueDate.toDate ? sh.dueDate.toDate() : (sh.dueDate ? new Date(sh.dueDate) : null); if (d) dd = d.toISOString().slice(0, 10); } catch (e) {}
    _draftSheet = { id: sh.id, page: sh.page || "", dueDate: dd, note: sh.note || "", image: sh.image || null };
    _renderSheetForm();
  };
  function _renderSheetForm() {
    _view = "sheetForm";
    _setTitle(_draftSheet.id ? "تعديل شيت" : "إضافة شيت");
    _setHeaderAction("");
    const body = _body();
    if (!body) return;
    body.innerHTML = `
      <div class="sht-form">
        <label class="sht-label">صفحة الكتاب</label>
        <input class="sht-input" id="shtFPage" value="${_esc(_draftSheet.page)}" oninput="window.SheetatyModule._setSheetField('page', this.value)">
        <label class="sht-label">تاريخ التسليم</label>
        <input class="sht-input" type="date" id="shtFDue" value="${_esc(_draftSheet.dueDate)}" onchange="window.SheetatyModule._setSheetField('dueDate', this.value)">
        <label class="sht-label">ملاحظة (اختياري)</label>
        <textarea class="sht-input sht-textarea" id="shtFNote" oninput="window.SheetatyModule._setSheetField('note', this.value)">${_esc(_draftSheet.note)}</textarea>
        <label class="sht-label">صورة الشيت (اختياري)</label>
        <input type="file" accept="image/*" class="sht-file-input" onchange="window.SheetatyModule._pickImage(this.files[0])">
        <div id="shtImgProgress"></div>
        ${_draftSheet.image ? `<div class="sht-img-preview"><img src="${_draftSheet.image}" alt=""></div>` : ""}
        <div class="sht-form-actions">
          <button class="sht-btn-primary" onclick="window.SheetatyModule._saveSheet()"><i class="fa-solid fa-floppy-disk"></i> إضافة الشيت</button>
          <button class="sht-btn-cancel" onclick="window.SheetatyModule._cancelForm()">إلغاء</button>
        </div>
      </div>`;
  }
  window.SheetatyModule._setSheetField = function (k, v) { if (_draftSheet) {if(_draftSheet[k]!==v)delete _draftSheet._request;_draftSheet[k] = v;} };
  window.SheetatyModule._pickImage = function (file) {
    if (!file || !_draftSheet) return;
    const prog = document.getElementById("shtImgProgress");
    if (prog) prog.innerHTML = `<div class="sht-upload-pct">0%</div>`;
    const draft=_draftSheet,uploadId=crypto.randomUUID();draft._uploadId=uploadId;draft._uploading=true;
    window.uploadToCloudinaryWithProgress(file, (p) => {
      if(_draftSheet!==draft||draft._uploadId!==uploadId)return;
      if (prog && p.pct != null) prog.innerHTML = `<div class="sht-upload-pct">${p.pct}%</div>`;
    }).then((res) => {
      if(_draftSheet!==draft||draft._uploadId!==uploadId)return;draft._uploading=false;delete draft._request;_draftSheet.image = res.url;
      if (prog) prog.innerHTML = `<div class="sht-upload-pct sht-done-pct"><i class="fa-solid fa-check"></i> تم رفع الصورة</div>`;
    }).catch(() => {
      if(_draftSheet!==draft||draft._uploadId!==uploadId)return;draft._uploading=false;
      if (prog) prog.innerHTML = `<div class="sht-upload-pct sht-fail-pct">فشل رفع الصورة</div>`;
    });
  };
  window.SheetatyModule._saveSheet = async function () {
    if (_busy || !_draftSheet || !_currentSubjectId) return;
    if(_draftSheet._uploading){window.toast?.("استنى رفع الصورة يخلص","error");return;}
    const page = (_draftSheet.page || "").trim();
    if (!page || !_draftSheet.dueDate) { window.toast?.("اكتب صفحة الكتاب وتاريخ التسليم", "error"); return; }
    _busy = true;
    try {
      if(_sql()){
        const draft=_draftSheet,subject=_currentSubjectId,uid=_uid(),world=_worldId();draft._id=draft._id||crypto.randomUUID();draft._request=draft._request||crypto.randomUUID();
        const data={page,dueDate:new Date(draft.dueDate).toISOString(),note:draft.note||null,image:draft.image||null};if(!draft.id)data.subjectId=subject;
        const old=draft.id?_sheets.find(x=>x.id===draft.id):null;
        await SheetsStore.mutate('item',draft.id?'update':'create',draft.id||draft._id,data,old?.revision,draft._request);
        if(uid!==_uid()||world!==_worldId())return;await _load();await SheetatyModule._openSubject(subject);return;
      }
      const { db, doc, updateDoc, collection, runTransaction, serverTimestamp, increment } = await _fs();
      const dueDate = new Date(_draftSheet.dueDate);
      if (_draftSheet.id) {
        await updateDoc(doc(db, COL_SHEETS, _draftSheet.id), {
          page, dueDate, note: _draftSheet.note || null, image: _draftSheet.image || null,
        });
      } else {
        const wid = _worldId();
        const subjectId = _currentSubjectId;
        await runTransaction(db, async (tx) => {
          const subjRef = doc(db, COL_SUBJECTS, subjectId);
          const subjSnap = await tx.get(subjRef);
          if (!subjSnap.exists()) throw new Error("subject-missing");
          // sheetsCount هنا عدّاد ترقيم فقط (order) ولا يُنقَص أبدًا.
          // activeSheetsCount عدّاد منفصل للعرض الحي بس.
          const newOrder = (_num(subjSnap.data().sheetsCount) || 0) + 1;
          const sheetRef = doc(collection(db, COL_SHEETS));
          tx.set(sheetRef, {
            subjectId, worldId: wid, order: newOrder,
            page, dueDate, note: _draftSheet.note || null, image: _draftSheet.image || null,
            createdAt: serverTimestamp(), createdBy: _uid(),
          });
          tx.update(subjRef, { sheetsCount: newOrder, activeSheetsCount: increment(1) });
        });
      }
      await _load();
      await window.SheetatyModule._openSubject(_currentSubjectId);
    } catch (e) {
      // يفضل في الفورم لو فشل الحفظ
      console.error("[Sheetaty] saveSheet failed:", e);
      window.toast?.("تعذّر حفظ الشيت: " + ((e && (e.code || e.message)) || "خطأ غير معروف"), "error");
    } finally { _busy = false; }
  };
  window.SheetatyModule._deleteSheet = async function (id) {
    var _ok = window.confirmDelete ? await window.confirmDelete("هذه الشيتة") : window.confirm("حذف هذه الشيتة نهائيًا؟");
    if (!_ok) return;
    if (!_isAdmin() || !_currentSubjectId) return;
    try {
      if(_sql()){
        const old=_sheets.find(x=>x.id===id),subject=_currentSubjectId,uid=_uid(),world=_worldId();if(!old)return;
        old._deleteRequest=old._deleteRequest||crypto.randomUUID();await SheetsStore.mutate('item','delete',id,{},old.revision,old._deleteRequest);
        if(uid!==_uid()||world!==_worldId())return;await _load();await SheetatyModule._openSubject(subject);return;
      }
      const { db, doc, deleteDoc, updateDoc, increment } = await _fs();
      await deleteDoc(doc(db, COL_SHEETS, id));
      // activeSheetsCount فقط بينقص هنا — sheetsCount (عدّاد الترقيم) يفضل زي ما هو
      await updateDoc(doc(db, COL_SUBJECTS, _currentSubjectId), { activeSheetsCount: increment(-1) });
      await _load();
      await window.SheetatyModule._openSubject(_currentSubjectId);
    } catch (e) {}
  };

  /* ─────────────────────────────────────────
     أرشفة / إعادة فتح — تأكيد بـ checkbox إجباري
  ───────────────────────────────────────── */
  function _confirmModal({ title, body, checkboxLabel, confirmLabel, onConfirm }) {
    const root = _root();
    if (!root) return;
    const wrap = document.createElement("div");
    wrap.className = "sht-confirm-overlay";
    wrap.innerHTML = `
      <div class="sht-confirm-box">
        <div class="sht-confirm-title">${title}</div>
        <div class="sht-confirm-body">${body}</div>
        <label class="sht-confirm-check">
          <input type="checkbox" id="shtConfirmChk"> ${checkboxLabel}
        </label>
        <div class="sht-confirm-actions">
          <button class="sht-btn-cancel" id="shtConfirmCancel">إلغاء</button>
          <button class="sht-btn-primary" id="shtConfirmOk" disabled>${confirmLabel}</button>
        </div>
      </div>`;
    root.appendChild(wrap);
    const chk = wrap.querySelector("#shtConfirmChk");
    const okBtn = wrap.querySelector("#shtConfirmOk");
    chk.addEventListener("change", () => { okBtn.disabled = !chk.checked; });
    wrap.querySelector("#shtConfirmCancel").onclick = () => wrap.remove();
    okBtn.onclick = async () => { okBtn.disabled = true; await onConfirm(); wrap.remove(); };
  }

  window.SheetatyModule._confirmArchive = function (id) {
    if (!_isAdmin()) return;
    _confirmModal({
      title: "أرشفة المادة؟",
      body: "سيتم إغلاق هذه المادة ونقلها إلى الأرشيف. ستظل جميع الشيتات والبيانات محفوظة ويمكن الوصول إليها من الأرشيف.",
      checkboxLabel: "أفهم أن المادة ستُغلق وتُنقل إلى الأرشيف",
      confirmLabel: "أرشفة المادة",
      onConfirm: async () => {
        try {
          if(_sql()){
            const old=_subjects.find(x=>x.id===id),uid=_uid(),world=_worldId();if(!old)return;
            old._archiveRequest=old._archiveRequest||crypto.randomUUID();await SheetsStore.mutate('subject','archive',id,{},old.revision,old._archiveRequest);
            if(uid!==_uid()||world!==_worldId())return;await _load();await SheetatyModule._openSubject(id);return;
          }
          const { db, doc, updateDoc, serverTimestamp } = await _fs();
          await updateDoc(doc(db, COL_SUBJECTS, id), { status: "archived", archivedAt: serverTimestamp() });
          await _load();
          window.SheetatyModule._openSubject(id);
        } catch (e) {}
      },
    });
  };
  window.SheetatyModule._confirmReopen = function (id) {
    if (!_isAdmin()) return;
    _confirmModal({
      title: "إعادة فتح المادة؟",
      body: "سيتم نقل المادة من الأرشيف إلى المواد الحالية، ويمكن إضافة شيتات جديدة إليها.",
      checkboxLabel: "أفهم أن المادة ستصبح نشطة من جديد",
      confirmLabel: "فتح المادة",
      onConfirm: async () => {
        try {
          if(_sql()){
            const old=_subjects.find(x=>x.id===id),uid=_uid(),world=_worldId();if(!old)return;
            old._reopenRequest=old._reopenRequest||crypto.randomUUID();await SheetsStore.mutate('subject','reopen',id,{},old.revision,old._reopenRequest);
            if(uid!==_uid()||world!==_worldId())return;await _load();await SheetatyModule._openSubject(id);return;
          }
          const { db, doc, updateDoc } = await _fs();
          await updateDoc(doc(db, COL_SUBJECTS, id), { status: "active", archivedAt: null });
          await _load();
          window.SheetatyModule._openSubject(id);
        } catch (e) {}
      },
    });
  };

  /* ─────────────────────────────────────────
     تنقّل عام
  ───────────────────────────────────────── */
  window.SheetatyModule._back = function () {
    if (_view === "subjectForm") { _currentSubjectId ? _renderSubject() : _renderHome(); return; }
    if (_view === "sheetForm") { _renderSubject(); return; }
    if (_view === "subject") { ++_subjectGeneration; _currentSubjectId = null; _renderHome(); return; }
    window.SheetatyModule.close();
  };

  window.SheetatyModule.open = function () {
    const root = _root();
    if (!root) return;
    _completionsUid = null; // كل فتح للموديول يبدأ بقراءة إنجازات طازجة (مرة واحدة ثم تُعاد استخدامها بين المواد)
    root.classList.add("sht-open");
    root.style.display = "flex";
    _buildShell();
    if (_loaded) _renderHome(); else _load();
  };
  window.SheetatyModule.close = function () {
    ++_subjectGeneration;
    const root = _root();
    if (!root) return;
    root.classList.remove("sht-open");
    root.style.display = "none";
    root.innerHTML = "";
    _view = "home"; _currentSubjectId = null; _draftSubject = null; _draftSheet = null;
  };

  /* ─────────────────────────────────────────
     حارس تبديل الحساب — نفس نمط window._dmsGuardUser
     (js/dms-page.js): لو الحساب اتغيّر عن الحساب اللي
     الكاش الحالي محمّل عليه، صفّر كل حالة الموديول وأغلقه
     لو كان مفتوحًا، عشان منمنعش render لبيانات World قديم.
  ───────────────────────────────────────── */
  window.SheetatyModule._resetState = function () {
    const root = _root();
    const wasOpen = !!(root && root.classList.contains("sht-open"));
    if (wasOpen) window.SheetatyModule.close();
    _bariqSheetSnapshot = null;
    _loaded = false; _loadedUid = null;
    _subjects = []; _sheets = []; _completions = {}; _completionsUid = null;
    _view = "home"; _tab = "active";
    _currentSubjectId = null; _draftSubject = null; _draftSheet = null;
  };
  let _refreshBusy=false;window.addEventListener('sheets-changed',async()=>{if(_refreshBusy||_busy||!_root()?.classList.contains('sht-open')||!['home','subject'].includes(_view))return;_refreshBusy=true;const id=_currentSubjectId;try{if(_view==='subject'&&id)await SheetatyModule._openSubject(id);else await _load();}finally{_refreshBusy=false;}});
  let _worldSignature=null;setInterval(()=>{const sig=_uid()+'|'+_worldId();if(_worldSignature!==null&&sig!==_worldSignature)window.SheetatyModule._resetState();_worldSignature=sig;},400);
  window.addEventListener('sheets-authority-denied',e=>{if(e.detail?.uid===_uid()&&e.detail?.world===_worldId())window.SheetatyModule._resetState();});
  window._sheetatyGuardUser = function (uid) {
    if (_loadedUid && _loadedUid !== uid) window.SheetatyModule._resetState();
  };
})();
