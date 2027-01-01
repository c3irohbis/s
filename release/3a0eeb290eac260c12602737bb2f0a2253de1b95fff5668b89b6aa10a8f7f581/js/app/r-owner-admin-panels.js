import { AuthorityClient } from "../authority-client.js";
/* split from js/app-main.js (block R_owner_admin_panels) — verbatim code; cross-module state writes go through __set_* helpers */
import { collection, deleteDoc, doc, documentId, getCountFromServer, getDocs, limit, orderBy, query, serverTimestamp, startAfter, updateDoc, where } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { ROLES, db } from "./a-init-config.js";
import { AUDIT_ACTIONS, writeAuditLog } from "./c-upload-audit-stub.js";
import { canModifyUser, canSetRole, currentRole, currentUser, displayEmail, isOwner } from "./d-state-roles-email.js";
import { confirm } from "./e-toast-confirm.js";
import { toggleChatBan } from "./n-admin-ban-unban.js";
import { renderUserDisplay } from "./s-badges-display.js";
import { esc } from "./v-profile-cards-picctx.js";
/* قراءة محدودة لدليل المستخدمين: صفحات 300، مفيش استعلام بلا حد.
   لو صفحة فشلت بعد ما جمعنا صفحات، نعرض اللي اتجمع بدل ما نضيّع الكل. */
const HARD_DELETE_ENABLED = true;    /* عمر وافق: حذف حساب الدخول كمان — الزرار مفتوح */
const USERS_PAGE = 300;
const USERS_MAX_PAGES = 100;
/* شرط المسار الاحتياطي: العالم بس. مفيش أي شرط حذف في الاستعلام — الحذف في الكود بعد القراءة. */
function _fallbackClauses(world) {
  return (world && world !== 'all') ? [where("worldId", "==", world)] : [];
}
async function _pagedUsers(world) {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < USERS_MAX_PAGES; page++) {
    const clauses = [..._fallbackClauses(world), orderBy(documentId(), "asc")];
    if (cursor) clauses.push(startAfter(cursor));
    let snap;
    try { snap = await getDocs(query(collection(db, "users"), ...clauses, limit(USERS_PAGE))); }
    catch (e) { if (rows.length) { console.warn("users page failed, showing loaded pages:", e?.code || e); break; } throw e; }
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
    if (snap.docs.length < USERS_PAGE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  /* الحذف الناعم في الكود: authorityDeleted === true بس. false أو الحقل الغايب = ظاهر. */
  return rows.filter(u => u.authorityDeleted !== true);
}
/* ══════════════════════════════════════════
   OWNER PANEL — Stats & User Management
══════════════════════════════════════════ */
/* ══════════════════════════════════════════
   USERS MANAGER MODAL — open / close
══════════════════════════════════════════ */
function openUsersManager() {
  if (!isOwner()) return;
  const modal = document.getElementById("usersManagerModal");
  if (!modal) return;
  modal.style.display = "block";
  // تحميل المستخدمين عند الفتح
  loadOwnerUsers();
  loadOwnerStats();
}

function closeUsersManager() {
  const modal = document.getElementById("usersManagerModal");
  if (modal) {
    modal.style.animation = "um-slide-out .22s cubic-bezier(.4,0,.2,1) forwards";
    setTimeout(() => {
      modal.style.display = "none";
      modal.style.animation = "";
    }, 220);
  }
}
window.openUsersManager  = openUsersManager;
window.closeUsersManager = closeUsersManager;

let _ownerStatsPending = null;
let _ownerStatsCache = null;   /* {at, v:[total,admins,banned,users]} — كاش 10 دقايق */
async function loadOwnerStats() {
  if (_ownerStatsPending) return _ownerStatsPending;
  _ownerStatsPending = (async () => {
    try {
      /* من المخزن على الجهاز: العدّادات مش محتاجة أي قراءة */
      const _cachedCounts = (window.UsersCache && window.isOwner && window.isOwner())
        ? window.UsersCache.counts(_panelWorld()) : null;
      if (_cachedCounts) {
        document.getElementById("statTotal").textContent = _cachedCounts[0];
        document.getElementById("statAdmins").textContent = _cachedCounts[1];
        document.getElementById("statBanned").textContent = _cachedCounts[2];
        document.getElementById("statUsers").textContent = _cachedCounts[3];
        const subElC = document.getElementById("umHeaderSub");
        if (subElC) subElC.textContent = `${_cachedCounts[0]} مستخدم · ${_cachedCounts[1]} أدمن · ${_cachedCounts[2]} محظور`;
        return;
      }
      /* كاش عميل 10 دقايق — العدّادات مش بتتقرأ مع كل فتح */
      if (_ownerStatsCache && (Date.now() - _ownerStatsCache.at) < 600000) {
        const c = _ownerStatsCache.v;
        document.getElementById("statTotal").textContent = c[0];
        document.getElementById("statAdmins").textContent = c[1];
        document.getElementById("statBanned").textContent = c[2];
        document.getElementById("statUsers").textContent = c[3];
        const subEl0 = document.getElementById("umHeaderSub");
        if (subEl0) subEl0.textContent = `${c[0]} مستخدم · ${c[1]} أدمن · ${c[2]} محظور`;
        return;
      }
      const counts = await Promise.all([
        getCountFromServer(collection(db, "users")),
        getCountFromServer(query(collection(db, "users"), where("role", "==", ROLES.ADMIN))),
        getCountFromServer(query(collection(db, "users"), where("isBanned", "==", true))),
        getCountFromServer(query(collection(db, "users"), where("role", "==", ROLES.USER)))
      ]);
      const [total, admins, banned, users] = counts.map(snap => snap.data().count);
      _ownerStatsCache = { at: Date.now(), v: [total, admins, banned, users] };
      document.getElementById("statTotal").textContent = total;
      document.getElementById("statAdmins").textContent = admins;
      document.getElementById("statBanned").textContent = banned;
      document.getElementById("statUsers").textContent = users;
      const subEl = document.getElementById("umHeaderSub");
      if (subEl) subEl.textContent = `${total} مستخدم · ${admins} أدمن · ${banned} محظور`;
    } catch(e) { console.error("owner counts:", e); }
  })().finally(() => { _ownerStatsPending = null; });
  return _ownerStatsPending;
}


let _allOwnerUsers = [];
/* بعد أي تغيير على مستخدم: نبلّغ البوابة تزوّد مفتاح الإصدار عشان الكاش يتجدد */
async function _bumpUsersCache() {
  try {
    // مهلة صغيرة: Firestore REST ممكن يرجّع النسخة القديمة لحظة الكتابة،
    // فلو بنينا الكاش فورًا كان هيتخزن قديم لمدة الـTTL.
    await new Promise(r => setTimeout(r, 1500));
    const user = window.currentUser;
    if (!user || typeof user.getIdToken !== 'function') return;
    const token = await user.getIdToken();
    /* قايمة المستخدمين بقت مقسومة صفحات بمفتاح إصدار هيكلي (users:struct)،
       فالإبطال لازم يزوّد الإصدار ده — bump القديم بقى مالوش تأثير على الصفحات. */
    await fetch('https://bliss-gateway.cairohbis.workers.dev/v1/users/structbump', {
      method: 'POST', headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }, body: '{}'
    });
  } catch (_) {}
}

/* قائمة المستخدمين من البوابة (كاش بمفتاح إصدار) — قراءة Firestore فقط لو البوابة فشلت */
const GW_PAGE_SIZE = 50;

/* ── عالم اللوحة: مصدر واحد للقائمة والتعديل مع بعض ──
   الأونر: sessionStorage.activeWorld — قيمة صالحة = عالم محدد، 'all' أو مفيش = كل العوالم.
   غيره: عالمه من currentUserWorldId() (من مستند المستخدم المحمّل أصلًا — صفر قراءة).
   ملاحظة: activeWorldContext() مش مستخدمة هنا لأنها بترجّع is_2 افتراضيًا للأونر،
   وكانت هتضيّق عرضه من غير ما يختار. */
function _panelWorld() {
  if (window.isOwner && window.isOwner()) {
    const w = sessionStorage.getItem('activeWorld');
    if (w === 'all') return 'all';
    return (typeof window.isValidWorldId === 'function' && window.isValidWorldId(w)) ? w : 'all';
  }
  return (typeof window.currentUserWorldId === 'function') ? window.currentUserWorldId() : null;
}

/* مبدّل العالم — للأونر فقط. «كل العوالم» = مفيش world في الطلب. */
function _renderWorldSwitcher() {
  const list = document.getElementById("ownerUsersList");
  if (!list || !list.parentElement) return;
  document.getElementById("ownerWorldSwitcher")?.remove();
  if (!(window.isOwner && window.isOwner())) return;
  const worlds = Array.isArray(window.WORLDS) ? window.WORLDS : [];
  const cur = _panelWorld();
  const sel = document.createElement("select");
  sel.id = "ownerWorldSwitcher";
  sel.className = "act-btn";
  const optAll = document.createElement("option");
  optAll.value = "all"; optAll.textContent = "كل العوالم"; optAll.selected = (cur === "all");
  sel.appendChild(optAll);
  worlds.forEach(w => {
    const o = document.createElement("option");
    o.value = w; o.textContent = w; o.selected = (w === cur);
    sel.appendChild(o);
  });
  sel.addEventListener("change", () => {
    try { sessionStorage.setItem("activeWorld", sel.value); } catch (_) {}
    loadOwnerUsers();
  });
  list.parentElement.insertBefore(sel, list);
}

let _gwUsersPromise = null;
let _gwUserPage = {};      /* uid -> رقم الصفحة، عشان patch يعدّل المكان الصح */
let _gwPageCount = 0;
async function _gatewayUsers(page = 1, world = null) {
  const user = window.currentUser;
  if (!user || typeof user.getIdToken !== 'function') return null;
  const token = await user.getIdToken();
  const _wq = (world && world !== 'all') ? '&world=' + encodeURIComponent(world) : '';
  const r = await fetch('https://bliss-gateway.cairohbis.workers.dev/v1/users/list?page=' + page + '&size=' + GW_PAGE_SIZE + _wq, {
    headers: { 'Authorization': 'Bearer ' + token }, cache: 'no-store'
  });
  if (!r.ok) return null;
  const j = await r.json();
  if (!j || j.source !== 'supabase' || !j.data || !Array.isArray(j.data.users)) return null;
  const rows = j.data.users.map(u => ({
    id: u.uid, uid: u.uid, role: u.role, worldId: u.worldId,
    isBanned: u.isBanned === true,
    /* العقد الأساسي (isChatBanned/photo) أولًا، وحقول التوافق القديمة كاحتياط.
       البوابة المنشورة حاليًا بتبعت chatBanned/photoURL من حقول غلط في فايربيس
       (chatBanned بدل isChatBanned، photoURL بدل photo) فالقيمة بتوصل false
       وفاضية. الإصلاح الحقيقي في الوركر؛ هنا بنقرأ الصح أول ما يوصل. */
    isChatBanned: (u.isChatBanned ?? u.chatBanned) === true,
    deleted: u.deleted === true,
    name: u.name || '', displayName: u.name || '', email: u.email || '',
    photoURL: u.photo || u.photoURL || ''
  })).filter(u => u.deleted !== true);
  rows.forEach(u => { _gwUserPage[u.uid] = page; });
  return { users: rows, hasMore: j.data.hasMore === true, page };
}

async function loadOwnerUsers() {
  const list = document.getElementById("ownerUsersList");
  if (!list) return;
  _renderWorldSwitcher();
  const _world = _panelWorld();
  const _owner = !!(window.isOwner && window.isOwner());
  /* مفيش عرض غير معزول: غير الأونر بلا عالم معروف = مفيش طلب خالص. */
  if (!_owner && !_world) { list.innerHTML = `<div class="empty-state">العالم غير محدد</div>`; return; }

  /* ١) القايمة من المخزن على الجهاز — صفر قراءات وصفر إعادة تحميل */
  const _cached = (window.UsersCache && _owner) ? window.UsersCache.rows(_world) : null;
  if (_cached && _cached.length) {
    _allOwnerUsers = _cached;
    renderOwnerUsers(_allOwnerUsers);
    _renderLoadMore(false);
    /* ٢) بوابة الـ15 دقيقة: أقل من 15 دقيقة = صفر، بعدها = قراءة واحدة على مستند التغييرات */
    if (window.UsersCache) {
      window.UsersCache.check(_world).then(r => {
        if (!r || !r.changed) return;
        const next = window.UsersCache.rows(_world);
        if (!next) return;
        _allOwnerUsers = next;
        renderOwnerUsers(_allOwnerUsers);
        loadOwnerStats();
      }).catch(() => {});
    }
    return;
  }

  /* ٣) أول فتح بس: تحميل كامل مرة واحدة، وبعدها يتخزن على الجهاز */
  list.innerHTML = `<div class="spinner"></div>`;
  try {
    _gwUserPage = {}; _gwPageCount = 1;
    const gw = await _gatewayUsers(1, _world);
    if (gw && gw.users && gw.users.length) {
      _allOwnerUsers = gw.users;
      if (window.UsersCache) window.UsersCache.seed(_world, _allOwnerUsers);
      renderOwnerUsers(_allOwnerUsers);
      _renderLoadMore(gw.hasMore);
      return;
    }
  } catch (_) {}
  try {
    _allOwnerUsers = await _pagedUsers(_world);
    if (window.UsersCache) window.UsersCache.seed(_world, _allOwnerUsers);
    renderOwnerUsers(_allOwnerUsers);
  } catch(e) {
    list.innerHTML = `<div class="empty-state">خطأ في تحميل المستخدمين</div>`;
    console.error(e);
  }
}

/* زر تحميل الصفحة اللي بعدها — كل صفحة كاش مستقل، أول فتح ليها بس بيكلّف */
function _renderLoadMore(hasMore) {
  const list = document.getElementById("ownerUsersList");
  if (!list) return;
  document.getElementById("ownerLoadMoreBtn")?.remove();
  if (!hasMore) return;
  const b = document.createElement("button");
  b.id = "ownerLoadMoreBtn"; b.className = "act-btn"; b.textContent = "تحميل المزيد";
  b.addEventListener("click", async () => {
    b.disabled = true; b.textContent = "بيحمّل...";
    const next = _gwPageCount + 1;
    let gw = null;
    try { gw = await _gatewayUsers(next, _panelWorld()); } catch (_) {}
    if (gw && gw.users && gw.users.length) {
      _gwPageCount = next;
      _allOwnerUsers = _allOwnerUsers.concat(gw.users);
      renderOwnerUsers(_allOwnerUsers);
      _renderLoadMore(gw.hasMore);
    } else { b.disabled = false; b.textContent = "تحميل المزيد"; }
  });
  list.appendChild(b);
}

/* تعديل مستخدم واحد جوه الصفحة المتكاشة على البوابة = 0 قراءة فايربيس */
async function _patchUserCache(uid, fields) {
  const page = _gwUserPage[uid] || 1;
  try {
    const user = window.currentUser;
    if (!user || typeof user.getIdToken !== 'function') return;
    const token = await user.getIdToken();
    /* العالم لازم يبقى في الـURL: البوابة بتقراه من searchParams لكل العمليات،
       فلو اتبعت في الجسم بس هتقراه 'all' ومفتاح الكاش ما يطابقش. */
    const _pw = _panelWorld();
    const _wq = (_pw && _pw !== 'all') ? '?world=' + encodeURIComponent(_pw) : '';
    const r = await fetch('https://bliss-gateway.cairohbis.workers.dev/v1/users/patch' + _wq, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page, size: GW_PAGE_SIZE, uid, fields })
    });
    if (!r.ok) throw Error('patch-' + r.status);
    const j = await r.json();
    if (!j?.data?.patched) throw Error(j?.data?.reason || 'patch-failed');
  } catch (e) { await _bumpUsersCache(); }
}

/* تعريض التعديل في المكان لباقي مسارات تعديل المستخدم (حظر الشات من أي مكان) */
window.__patchUsersCache = (uid, fields) => _patchUserCache(uid, fields);

function renderOwnerUsers(users) {
  const list = document.getElementById("ownerUsersList");
  if (!list) return;
  list.innerHTML = "";
  if (!users.length) { list.innerHTML = `<div class="empty-state">لا توجد نتائج</div>`; return; }

  users.forEach(u => {
    const uid        = u.uid || u.id;
    const uRole      = u.role || ROLES.USER;
    const isSelf     = uid === currentUser?.uid;
    const isOwnerDoc = uRole === ROLES.OWNER;

    const roleBadges = {
      owner: `<span class="badge badge-owner"><i class="fa-solid fa-crown"></i> Owner</span>`,
      admin: `<span class="badge badge-admin"><i class="fa-solid fa-gear"></i> Admin</span>`,
      user:  `<span class="badge badge-user"><i class="fa-solid fa-circle-user"></i> User</span>`
    };
    const bannedBadge    = u.isBanned     ? `<span class="badge badge-banned">محظور</span>` : "";
    const chatBanBadge   = u.isChatBanned ? `<span class="badge badge-chatban"><i class="fa-solid fa-ban"></i> شات</span>` : "";
    /* الأفاتار من نفس بيانات الصف — صفر قراءات إضافية. photo الأساسي، photoURL احتياطي،
       والافتراضي زي باقي الموقع لما الحقل فاضي. */
    const _photo = String(u.photo || u.photoURL || "").trim();
    const _avatarStyle = "width:40px;height:40px;border-radius:50%;object-fit:cover;flex:0 0 40px;margin-inline-end:10px;display:block";
    const avatar = _photo
      ? `<img class="u-avatar" src="${esc(_photo)}" alt="" loading="lazy" style="${_avatarStyle}">`
      : (typeof window._defaultAvatarHTML === "function"
          ? `<div class="u-avatar u-avatar-default" style="${_avatarStyle};overflow:hidden">${window._defaultAvatarHTML(u.gender, 40)}</div>`
          : `<div class="u-avatar u-avatar-default" style="${_avatarStyle};background:var(--card2,#2a2a2a)"></div>`);

    const div = document.createElement("div");
    div.className = "user-card";
    div.innerHTML = `
      ${avatar}
      <div class="user-info">
        <div class="u-name">${renderUserDisplay(u.name||"—", u)} ${isSelf ? '<span style="font-size:10px;color:var(--muted)">(أنت)</span>' : ""}</div>
        <div class="u-email">${esc(displayEmail(u.email))}</div>
        <div class="u-badges">${roleBadges[uRole]||""} ${bannedBadge} ${chatBanBadge}</div>
      </div>
      <div class="user-actions" id="oactions-${uid}"></div>
    `;

    const actionsEl = div.querySelector(`#oactions-${uid}`);

    if (!isSelf && !isOwnerDoc && canModifyUser(currentRole, uRole)) {

      // Ban / Unban (account)
      const banBtn = document.createElement("button");
      banBtn.className = `act-btn ${u.isBanned ? "unban" : "ban"}`;
      banBtn.innerHTML = u.isBanned ? '<i class="fa-solid fa-check"></i> رفع الحظر' : '<i class="fa-solid fa-ban"></i> حظر الحساب';
      banBtn.addEventListener("click", async () => {
        const ok = await confirm(u.isBanned ? "رفع الحظر" : "حظر المستخدم",
          `${u.isBanned ? "هل تريد رفع الحظر عن" : "هل تريد حظر"} "${esc(u.name||"هذا المستخدم")}"؟`);
        if (!ok) return;
        banBtn.disabled = true; banBtn.textContent = "جاري...";
        try {
          if (AuthorityClient.enabled()) await AuthorityClient.mutate(currentUser, uid, "ban", !u.isBanned);
          else { await updateDoc(doc(db, "users", uid), { isBanned: !u.isBanned, updatedAt: serverTimestamp() }); await _patchUserCache(uid, { isBanned: !u.isBanned }); }
          try { window.AccountArchive?.log(uid, "ban", u.isBanned ? "banned" : "unbanned", u.isBanned ? "unbanned" : "banned"); } catch (e) { if (!AuthorityClient.enabled()) throw e; }
          // ── Audit Log ──
          await writeAuditLog(
            u.isBanned ? AUDIT_ACTIONS.UNBAN_USER : AUDIT_ACTIONS.BAN_USER,
            { method: 'account_ban' },
            uid,
            u.name || '—'
          ).catch(() => { if (!AuthorityClient.enabled()) throw Error('audit-failed'); console.warn('Compatibility audit not saved'); });
          toast(u.isBanned ? "تم رفع الحظر" : "تم الحظر");
          loadOwnerUsers(); loadOwnerStats();
        } catch(e) { toast("فشل التحديث","error"); banBtn.disabled=false; }
      });
      actionsEl.appendChild(banBtn);

      /* ── حذف نهائي شامل: زرار + دايلوج موحد + تأكيد تاني صريح ──
         الكود جاهز ومخبّي ورا علم واحد (HARD_DELETE_ENABLED). لما عمر يقرر حذف حساب الدخول
         كمان، بيتغيّر العلم + الخطوة الأخيرة في الوركر — مش بناء جديد. */
      if (isOwner()) {
        const delBtn = document.createElement("button");
        delBtn.className = "act-btn del";
        if (!HARD_DELETE_ENABLED) {
          delBtn.disabled = true;
          delBtn.title = "الحذف الشامل لسه مقفول لحد قرار حساب الدخول";
          delBtn.innerHTML = '<i class="fa-solid fa-trash"></i> حذف شامل (قريبًا)';
          delBtn.addEventListener("click", (ev) => { ev.preventDefault(); toast("الحذف الشامل لسه مقفول — مستني قرار حساب الدخول", "error"); });
          actionsEl.appendChild(delBtn);
        } else {
          delBtn.innerHTML = '<i class="fa-solid fa-trash"></i> حذف شامل';
          delBtn.addEventListener("click", async () => {
            const name = u.name || "هذا المستخدم";
            const ok1 = await confirm("حذف نهائي شامل",
              `سيتم حذف كل حاجة عن "${esc(name)}": سجله ورسايله العامة والخاصة وحضوره ودرجاته ومصروفاته ورسومه، وحساب الدخول بتاعه كمان. الحذف نهائي ولا يمكن التراجع، ومش هيعرف يسجّل دخول بنفس الإيميل تاني إلا لو عمل حساب جديد من الأول.`);
            if (!ok1) return;
            const ok2 = await confirm("تأكيد أخير",
              `هل أنت متأكد؟ "${esc(name)}" مش هيرجع تاني. اضغط تأكيد لبدء الحذف.`);
            if (!ok2) return;
            delBtn.disabled = true; delBtn.textContent = "بيحذف...";
            try {
              const token = await window.currentUser.getIdToken();
              const res = await fetch("https://bliss-gateway.cairohbis.workers.dev/v1/admin/users/delete", {
                method: "POST",
                headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
                body: JSON.stringify({ uid })
              });
              const out = await res.json();
              if (!res.ok || !out.ok) {
                const bad = (out.failed || []).map(f => f.step).slice(0, 3).join(", ");
                toast("الحذف وقف: " + (bad || ("HTTP " + res.status)), "error");
                delBtn.disabled = false; delBtn.innerHTML = '<i class="fa-solid fa-trash"></i> حذف شامل';
                return;
              }
              try { window.UsersCache?.remove(_panelWorld(), uid); } catch (_) {}
              try { await _patchUserCache(uid, {}); } catch (_) {}
              await writeAuditLog(AUDIT_ACTIONS.DELETE_USER || "delete_user", { method: 'hard_delete_cascade' }, uid, name).catch(() => {});
              toast("تم حذف العضو وكل بياناته نهائيًا");
              loadOwnerUsers(); loadOwnerStats();
            } catch (e) {
              console.error("hard delete:", e);
              toast("فشل الحذف", "error");
              delBtn.disabled = false; delBtn.innerHTML = '<i class="fa-solid fa-trash"></i> حذف شامل';
            }
          });
          actionsEl.appendChild(delBtn);
        }
      }

      // ── حظر الشات / رفعه — Owner يملك الصلاحيتين ──
      const chatBanBtn = document.createElement("button");
      chatBanBtn.className   = `act-btn ${u.isChatBanned ? "chatunban" : "chatban"}`;
      chatBanBtn.innerHTML = u.isChatBanned ? '<i class="fa-solid fa-comments"></i> رفع حظر الشات' : '<i class="fa-solid fa-volume-xmark"></i> حظر الشات';
      chatBanBtn.addEventListener("click", () => {
        // قراءة الحالة الحية من الـ class (بعد أي toggle سابق)
        const nowBanned = chatBanBtn.classList.contains("chatunban");
        toggleChatBan(uid, u.name || "هذا المستخدم", nowBanned, chatBanBtn, (newBannedState) => {
          // تحديث الـ cache المحلي للـ search/filter
          const cached = _allOwnerUsers.find(x => (x.uid || x.id) === uid);
          if (cached) cached.isChatBanned = newBannedState;
          // تحديث الـ badge داخل الكارت مباشرة
          const badgesEl = div.querySelector(".u-badges");
          if (badgesEl) {
            const oldBadge = badgesEl.querySelector(".badge-chatban");
            if (newBannedState && !oldBadge) {
              const s = document.createElement("span");
              s.className = "badge badge-chatban"; s.innerHTML = "<i class=\"fa-solid fa-ban\"></i> شات";
              badgesEl.appendChild(s);
            } else if (!newBannedState && oldBadge) { oldBadge.remove(); }
          }
        });
      });
      actionsEl.appendChild(chatBanBtn);

      // Promote / Demote — Owner only
      if (isOwner() && canSetRole(currentRole, uRole, uRole === ROLES.ADMIN ? ROLES.USER : ROLES.ADMIN)) {
        const roleBtn = document.createElement("button");
        const isCurrentlyAdmin = uRole === ROLES.ADMIN;
        roleBtn.className   = `act-btn ${isCurrentlyAdmin ? "demote" : "promote"}`;
        roleBtn.innerHTML = isCurrentlyAdmin ? '<i class="fa-solid fa-chevron-down"></i> إزالة أدمن' : '<i class="fa-solid fa-chevron-up"></i> ترقية أدمن';
        roleBtn.addEventListener("click", async () => {
          const newRole = isCurrentlyAdmin ? ROLES.USER : ROLES.ADMIN;
          const label   = isCurrentlyAdmin ? "مستخدم عادي" : "أدمن";
          const ok = await confirm("تغيير الصلاحية",
            `هل تريد تغيير صلاحية "${esc(u.name||"هذا المستخدم")}" إلى "${label}"؟`);
          if (!ok) return;
          roleBtn.disabled = true; roleBtn.textContent = "جاري...";
          try {
            if (AuthorityClient.enabled()) await AuthorityClient.mutate(currentUser, uid, "role", newRole);
            else { await updateDoc(doc(db, "users", uid), { role: newRole, updatedAt: serverTimestamp() }); await _patchUserCache(uid, { role: newRole }); }
            try { window.AccountArchive?.log(uid, "role", uRole, newRole); } catch (e) { if (!AuthorityClient.enabled()) throw e; }
            // ── Audit Log ──
            await writeAuditLog(
              isCurrentlyAdmin ? AUDIT_ACTIONS.DEMOTE_ADMIN : AUDIT_ACTIONS.PROMOTE_ADMIN,
              { oldRole: uRole, newRole },
              uid,
              u.name || '—'
            ).catch(() => { if (!AuthorityClient.enabled()) throw Error('audit-failed'); console.warn('Compatibility audit not saved'); });
            toast(`تم تغيير الصلاحية إلى "${label}"`);
            loadOwnerUsers(); loadOwnerStats();
          } catch(e) { toast("فشل تغيير الصلاحية","error"); roleBtn.disabled=false; }
        });
        actionsEl.appendChild(roleBtn);
      }

    } else if (isOwnerDoc) {
      const prot = document.createElement("span");
      prot.style.cssText = "font-size:10px;color:var(--gold);font-weight:700;text-align:center;padding:4px 8px;display:block;";
      prot.innerHTML = '<i class="fa-solid fa-lock"></i> محمي';
      actionsEl.appendChild(prot);
    } else if (isSelf) {
      const self = document.createElement("span");
      self.style.cssText = "font-size:10px;color:var(--muted);padding:4px 8px;display:block;";
      self.textContent = "—";
      actionsEl.appendChild(self);
    }

    list.appendChild(div);
  });
}

/* ══════════════════════════════════════════
   ADMIN PANEL — User List
   Admin: ban/unban users only (NOT other admins, NOT owner)
   Admin: can ban from chat but CANNOT unban chat
══════════════════════════════════════════ */
let _allAdminUsers = [];

async function loadAdminUsers() {
  const list = document.getElementById("adminUsersList");
  if (!list) return;
  list.innerHTML = `<div class="spinner"></div>`;
  try {
    // ✅ Admin Isolation: الأونر يبقى Global بلا فلترة — الأدمن العادي يرى فقط
    // المستخدمين اللي user.worldId بتاعهم يطابق currentUserWorldId(). مستخدم
    // بلا worldId لا يُعامَل كأنه تابع لعالم الأدمن.
    const _myWorld = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
    const _owner = isOwner();
    if (!_owner && !_myWorld) { _allAdminUsers = []; renderAdminUsers(_allAdminUsers); return; }
    /* الأدمن العادي: القراءة نفسها محدودة بعالمه (مش فلترة بعد قراءة العالم كله) */
    const _allFetched = await _pagedUsers(_owner ? _panelWorld() : _myWorld);
    _allAdminUsers = _owner ? _allFetched : _allFetched.filter(u => u.worldId === _myWorld);
    renderAdminUsers(_allAdminUsers);
  } catch(e) {
    list.innerHTML = `<div class="empty-state">خطأ في التحميل</div>`;
    console.error(e);
  }
}

function renderAdminUsers(users) {
  const list = document.getElementById("adminUsersList");
  if (!list) return;
  list.innerHTML = "";
  if (!users.length) { list.innerHTML = `<div class="empty-state">لا توجد نتائج</div>`; return; }

  users.forEach(u => {
    const uid        = u.uid || u.id;
    const uRole      = u.role || ROLES.USER;
    const isSelf     = uid === currentUser?.uid;
    const isOwnerDoc = uRole === ROLES.OWNER;

    if (isOwnerDoc) return; // Admin cannot see/touch owner

    const roleBadges = {
      admin: `<span class="badge badge-admin"><i class="fa-solid fa-gear"></i> Admin</span>`,
      user:  `<span class="badge badge-user"><i class="fa-solid fa-circle-user"></i> User</span>`
    };
    const bannedBadge  = u.isBanned     ? `<span class="badge badge-banned">محظور</span>` : "";
    const chatBanBadge = u.isChatBanned ? `<span class="badge badge-chatban"><i class="fa-solid fa-ban"></i> شات</span>` : "";

    const div = document.createElement("div");
    div.className = "user-card";
    div.innerHTML = `
      <div class="user-info">
        <div class="u-name">${renderUserDisplay(u.name||"—", u)} ${isSelf ? '<span style="font-size:10px;color:var(--muted)">(أنت)</span>' : ""}</div>
        <div class="u-email">${esc(displayEmail(u.email))}</div>
        <div class="u-badges">${roleBadges[uRole]||""} ${bannedBadge} ${chatBanBadge}</div>
      </div>
      <div class="user-actions"></div>
    `;

    const actionsEl = div.querySelector(".user-actions");

    if (!isSelf && uRole !== ROLES.ADMIN) {
      // Account ban (users only)
      const banBtn = document.createElement("button");
      banBtn.className   = `act-btn ${u.isBanned ? "unban" : "ban"}`;
      banBtn.innerHTML = u.isBanned ? '<i class="fa-solid fa-check"></i> رفع الحظر' : '<i class="fa-solid fa-ban"></i> حظر الحساب';
      banBtn.addEventListener("click", async () => {
        // ✅ Admin Isolation: تحقق مباشر وقت التنفيذ (وليس فقط اعتمادًا على
        // أن المستخدم ظهر في قائمة مفلترة) — الأونر يتجاوز هذا التحقق.
        if (!isOwner()) {
          const _myWorld = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
          if (!u.worldId || u.worldId !== _myWorld) { toast("غير مصرح — هذا المستخدم لا يتبع عالمك", "error"); return; }
        }
        const ok = await confirm(u.isBanned ? "رفع الحظر" : "حظر المستخدم",
          `${u.isBanned ? "هل تريد رفع الحظر عن" : "هل تريد حظر"} "${esc(u.name||"هذا المستخدم")}"؟`);
        if (!ok) return;
        banBtn.disabled = true; banBtn.textContent = "جاري...";
        try {
          if (AuthorityClient.enabled()) await AuthorityClient.mutate(currentUser, uid, "ban", !u.isBanned);
          else { await updateDoc(doc(db, "users", uid), { isBanned: !u.isBanned, updatedAt: serverTimestamp() }); await _patchUserCache(uid, { isBanned: !u.isBanned }); }
          try { window.AccountArchive?.log(uid, "ban", u.isBanned ? "banned" : "unbanned", u.isBanned ? "unbanned" : "banned"); } catch (e) { if (!AuthorityClient.enabled()) throw e; }
          // ── Audit Log ──
          await writeAuditLog(
            u.isBanned ? AUDIT_ACTIONS.UNBAN_USER : AUDIT_ACTIONS.BAN_USER,
            { method: 'account_ban', byRole: 'admin' },
            uid,
            u.name || '—'
          ).catch(() => { if (!AuthorityClient.enabled()) throw Error('audit-failed'); console.warn('Compatibility audit not saved'); });
          toast(u.isBanned ? "تم رفع الحظر" : "تم الحظر");
          loadAdminUsers();
        } catch(e) {
          toast("فشل التحديث","error");
          banBtn.disabled=false;
          banBtn.innerHTML = u.isBanned ? '<i class="fa-solid fa-check"></i> رفع الحظر' : '<i class="fa-solid fa-ban"></i> حظر الحساب';
        }
      });
      actionsEl.appendChild(banBtn);

      // ── حظر الشات — Admin: حظر فقط / Owner: يستخدم لوحته الخاصة ──
      if (!u.isChatBanned) {
        const chatBanBtn = document.createElement("button");
        chatBanBtn.className   = "act-btn chatban";
        chatBanBtn.innerHTML = '<i class="fa-solid fa-volume-xmark"></i> حظر الشات';
        chatBanBtn.addEventListener("click", () => {
          // ✅ Admin Isolation: تحقق مباشر وقت التنفيذ — الأونر يتجاوز هذا التحقق.
          if (!isOwner()) {
            const _myWorld = (typeof window.currentUserWorldId === "function") ? window.currentUserWorldId() : null;
            if (!u.worldId || u.worldId !== _myWorld) { toast("غير مصرح — هذا المستخدم لا يتبع عالمك", "error"); return; }
          }
          toggleChatBan(uid, u.name || "هذا المستخدم", false, chatBanBtn, (newBannedState) => {
            // تحديث cache محلي
            const cached = _allAdminUsers.find(x => (x.uid || x.id) === uid);
            if (cached) cached.isChatBanned = newBannedState;
            // تحديث badge في كارت المستخدم
            const badgesEl = div.querySelector(".u-badges");
            if (badgesEl && newBannedState) {
              const s = document.createElement("span");
              s.className = "badge badge-chatban"; s.innerHTML = "<i class=\"fa-solid fa-ban\"></i> شات";
              badgesEl.appendChild(s);
            }
            // Admin لا يستطيع رفع الحظر — استبدال الزر بـ note
            if (newBannedState) {
              setTimeout(() => {
                chatBanBtn.replaceWith(buildChatBannedNote());
              }, 400);
            }
          });
        });
        actionsEl.appendChild(chatBanBtn);
      } else {
        actionsEl.appendChild(buildChatBannedNote());
      }

      function buildChatBannedNote() {
        const note = document.createElement("span");
        note.className = "chatban-locked-note";
        note.title = "فقط الأونر يستطيع رفع حظر الشات";
        note.innerHTML = `<i class="fa-solid fa-volume-xmark"></i> محظور الشات <span style="color:var(--muted);font-size:9px;">(الأونر فقط يرفع)</span>`;
        return note;
      }
    }

    list.appendChild(div);
  });
}

// Search filters
document.getElementById("adminSearchInput")?.addEventListener("input", e => {
  const q = e.target.value.trim();
  if (!q) { renderAdminUsers(_allAdminUsers); return; }
  const lower = q.toLowerCase();
  const isNumericId = /^\d{5,6}$/.test(q);
  renderAdminUsers(_allAdminUsers.filter(u =>
    (u.name||"").toLowerCase().includes(lower) ||
    (u.email||"").toLowerCase().includes(lower) ||
    (isNumericId && (u.publicId||"") === q)
  ));
});

document.getElementById("ownerSearchInput")?.addEventListener("input", e => {
  const q = e.target.value.trim();
  if (!q) { renderOwnerUsers(_allOwnerUsers); return; }
  const lower = q.toLowerCase();
  const isNumericId = /^\d{5,6}$/.test(q);
  renderOwnerUsers(_allOwnerUsers.filter(u =>
    (u.name||"").toLowerCase().includes(lower) ||
    (u.email||"").toLowerCase().includes(lower) ||
    (isNumericId && (u.publicId||"") === q)
  ));
});

// index.html (users manager refresh button) calls these from an inline onclick, so they must be on window
window.loadOwnerUsers = loadOwnerUsers;
window.loadOwnerStats = loadOwnerStats;

export { loadAdminUsers, loadOwnerStats };
