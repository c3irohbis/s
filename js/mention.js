import { collection, getDocs, query, orderBy, limit } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

/* ══════════════════════════════════════════
   MENTION SYSTEM — نظام المنشن @
   ▸ الشات العام فقط (قرار عمر، 13 ديسمبر): في الشات الخاص المنشن مقفول
     نهائيًا — مفيش قائمة @، مفيش إدخال منشن، مفيش إشعار، ومفيش أي قراءة
     على مستخدمي العالم
   ▸ بحث بالاسم أو publicId
   ▸ لا يلمس sendMessage أو أي نظام آخر
   ▸ صفر قراءة لكل أعضاء العالم: بحث بادئة بحد 20 صف عبر
     window._searchWorldUsers، والنتيجة تتضيّق محليًا وانت بتكتب
══════════════════════════════════════════ */

const MENTION_LIMIT = 20;           // أقصى صفوف في القائمة
const MENTION_TYPE_DEBOUNCE = 180;  // ms — تجميع ضغطات الكيبورد قبل أي استعلام
const _escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/* المنشن شغال في الشات العام بس. أي شات تاني (خاص أو بريق) = مفيش منشن. */
function _isPublicChat() { return window._currentChatId === "public"; }

let _mentionUsers    = [];
/* الأسماء اللي اتاختارت من القائمة في الرسالة الحالية: {uid,name}
   مسار إشعار العام بياخدها ببلاش (صفر قراءات) بدل ما يدور على الاسم */
let _pickedMentions  = [];
window._mentionTakePicked = function () { const out = _pickedMentions; _pickedMentions = []; return out; };
let _mentionActive   = false;
let _mentionQuery    = "";
let _mentionStart    = -1; // موضع @ في الـ input
let _activeIndex     = -1;

// ── جلب قائمة المستخدمين: استعلام بادئة محدود + تضييق محلي ──
let _mentionContext = null;
let _mentionServed = { q: null, list: [] };  // آخر نتيجة من السيرفر لبادئة معيّنة
let _mentionReqId = 0;

function _mapUser(d) {
  return { uid: d.uid || d.id, name: d.name || "", photo: d.photo || "", publicId: d.publicId || "", gender: d.gender || "" };
}

async function _fetchUsers() {
  // حارس القراءة: بره الشات العام مفيش أي استعلام على المستخدمين
  if (!_isPublicChat()) { _mentionUsers = []; return _mentionUsers; }
  const uid = window.currentUser?.uid || null;
  const world = window.activeWorldContext?.() || null;
  const context = JSON.stringify([uid, world]);
  if (_mentionContext !== context) {
    _mentionContext = context; _mentionUsers = []; _mentionServed = { q: null, list: [] };
  }
  if (!uid || typeof window._searchWorldUsers !== "function") { _mentionUsers = []; return _mentionUsers; }

  const q = _mentionQuery.trim();
  // تضييق محلي: النتيجة اللي عندنا بادئة أوسع من اللي بيكتبه ومش كاملة → صفّيها بدون قراءة
  if (_mentionServed.q !== null && q.startsWith(_mentionServed.q) && _mentionServed.list.length < MENTION_LIMIT) {
    _mentionUsers = _mentionServed.list.filter(u =>
      !q || u.name.toLowerCase().startsWith(q.toLowerCase()) || (_mentionServed.list.length < MENTION_LIMIT && u.publicId === q)
    ).slice(0, MENTION_LIMIT);
    return _mentionUsers;
  }

  const reqId = ++_mentionReqId;
  try {
    const src = await window._searchWorldUsers(q, { limit: MENTION_LIMIT });
    if (reqId !== _mentionReqId) return _mentionUsers;            // رد قديم: اتجاهل
    if (window.currentUser?.uid !== uid || (window.activeWorldContext?.() || null) !== world) return [];
    _mentionServed = {
      q,
      list: src.map(_mapUser).filter(u => u.uid !== uid).sort((a, b) => a.name.localeCompare(b.name))
    };
    _mentionUsers = _mentionServed.list.slice(0, MENTION_LIMIT);
    return _mentionUsers;
  } catch (e) {
    if (reqId === _mentionReqId) { _mentionUsers = []; _mentionServed = { q: null, list: [] }; }
    return [];
  }
}

// ── تصفية محلية داخل النتيجة الحالية (بدون أي قراءة) ──
function _filterUsers(q) {
  const s = q.toLowerCase().trim();
  if (!s) return _mentionUsers.slice(0, MENTION_LIMIT);
  return _mentionUsers.filter(u =>
    u.name.toLowerCase().startsWith(s) || u.publicId === s
  ).slice(0, MENTION_LIMIT);
}

// ── بناء الـ dropdown ──
function _renderDropdown(users) {
  const el = document.getElementById("mentionDropdown");
  if (!el) return;

  const list = users.length
    ? users.map((u, i) => `
        <div class="mention-item${i === _activeIndex ? " active" : ""}" data-uid="${u.uid}" data-name="${_escHtml(u.name)}">
          ${u.photo
            ? `<img class="mention-avatar" src="${_escHtml(u.photo)}" alt="">`
            : `<div class="mention-avatar">${typeof window._defaultAvatarHTML === "function" ? window._defaultAvatarHTML(u.gender, 32) : ""}</div>`
          }
          <div>
            <div class="mention-name">${_escHtml(u.name)}</div>
            ${u.publicId ? `<div class="mention-id">#${_escHtml(u.publicId)}</div>` : ""}
          </div>
        </div>`).join("")
    : `<div class="mention-empty">لا توجد نتائج</div>`;

  el.innerHTML = `
    <div class="mention-search-wrap">
      <i class="fa-solid fa-magnifying-glass"></i>
      <input class="mention-search-inp" id="mentionSearchInp"
        placeholder="ابحث بالاسم أو الرقم..."
        value="${_escHtml(_mentionQuery)}"
        autocomplete="off">
    </div>
    <div class="mention-list" id="mentionList">${list}</div>`;

  // ربط البحث
  const inp = document.getElementById("mentionSearchInp");
  if (inp) {
    inp.focus();
    inp.selectionStart = inp.selectionEnd = inp.value.length;
    let inTimer = null;
    inp.addEventListener("input", e => {
      _mentionQuery = e.target.value;
      _activeIndex = -1;
      _renderDropdown(_filterUsers(_mentionQuery));
      clearTimeout(inTimer);
      inTimer = setTimeout(async () => {
        await _fetchUsers();
        if (_mentionActive) _renderDropdown(_filterUsers(_mentionQuery));
      }, MENTION_TYPE_DEBOUNCE);
    });
    inp.addEventListener("keydown", _onDropdownKey);
  }

  // ربط الكليك
  el.querySelectorAll(".mention-item").forEach(item => {
    item.addEventListener("click", () => _insertMention(item.dataset.name, item.dataset.uid));
  });
}

// ── إدراج المنشن في الـ input ──
function _insertMention(name, uid) {
  if (!_isPublicChat()) { _closeDropdown(); return; }
  if (uid && name && !_pickedMentions.some(p => p.uid === uid)) _pickedMentions.push({ uid, name });
  const input = document.getElementById("chatInput");
  if (!input) return;
  const val   = input.value;
  const before = val.substring(0, _mentionStart);
  const after  = val.substring(input.selectionStart);
  input.value  = before + "@" + name + " " + after;
  input.focus();
  const pos = (before + "@" + name + " ").length;
  input.setSelectionRange(pos, pos);
  _closeDropdown();
}

// ── إغلاق الـ dropdown ──
function _closeDropdown() {
  _mentionActive = false;
  _mentionQuery  = "";
  _mentionStart  = -1;
  _activeIndex   = -1;
  const el = document.getElementById("mentionDropdown");
  if (el) el.style.display = "none";
}

// ── فتح الـ dropdown ──
async function _openDropdown() {
  // الشات الخاص: مفيش قائمة @ خالص
  if (!_isPublicChat()) { _closeDropdown(); return; }
  _mentionActive = true;
  const el  = document.getElementById("mentionDropdown");
  const bar = document.querySelector(".newchat-shell .input-bar");
  if (!el) return;

  // حساب الموضع بناءً على شريط الإدخال في الشات الجديد
  if (bar) {
    const rect = bar.getBoundingClientRect();
    el.style.bottom = (window.innerHeight - rect.top + 6) + "px";
  }

  el.style.display = "flex";
  await _fetchUsers();
  _renderDropdown(_filterUsers(_mentionQuery));
}

// ── التنقل بالكيبورد داخل الـ dropdown ──
function _onDropdownKey(e) {
  const items = document.querySelectorAll("#mentionList .mention-item");
  if (e.key === "ArrowDown") {
    e.preventDefault();
    _activeIndex = Math.min(_activeIndex + 1, items.length - 1);
    _renderDropdown(_filterUsers(_mentionQuery));
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    _activeIndex = Math.max(_activeIndex - 1, 0);
    _renderDropdown(_filterUsers(_mentionQuery));
  } else if (e.key === "Enter" && _activeIndex >= 0) {
    e.preventDefault();
    const active = document.querySelector("#mentionList .mention-item.active");
    if (active) _insertMention(active.dataset.name, active.dataset.uid);
  } else if (e.key === "Escape") {
    _closeDropdown();
  }
}

// ── مراقبة chatInput ──
function _initMention() {
  const input = document.getElementById("chatInput");
  if (!input) { setTimeout(_initMention, 300); return; }

  let typeTimer = null;
  input.addEventListener("input", () => {
    // الشات الخاص: @ مجرد حرف عادي — لا قائمة، لا بحث، لا قراءة
    if (!_isPublicChat()) {
      _pickedMentions = [];
      if (_mentionActive) _closeDropdown();
      return;
    }
    const val = input.value;
    const pos = input.selectionStart;

    // ابحث عن @ قبل موضع الكيرسور
    let atPos = -1;
    for (let i = pos - 1; i >= 0; i--) {
      if (val[i] === "@") { atPos = i; break; }
      if (val[i] === " " || val[i] === "\n") break;
    }

    if (atPos !== -1) {
      _mentionStart = atPos;
      _mentionQuery = val.substring(atPos + 1, pos);
      clearTimeout(typeTimer);
      if (!_mentionActive) { _openDropdown(); return; }
      /* تضييق محلي فوري، ثم استعلام واحد بعد ما الكتابة تهدى */
      _renderDropdown(_filterUsers(_mentionQuery));
      typeTimer = setTimeout(async () => {
        await _fetchUsers();
        if (_mentionActive) _renderDropdown(_filterUsers(_mentionQuery));
      }, MENTION_TYPE_DEBOUNCE);
    } else {
      clearTimeout(typeTimer);
      if (_mentionActive) _closeDropdown();
    }
  });

  input.addEventListener("keydown", e => {
    if (!_mentionActive) return;
    if (["ArrowDown","ArrowUp","Enter","Escape"].includes(e.key)) {
      _onDropdownKey(e);
    }
  });

  // إغلاق عند الضغط خارج الـ dropdown
  document.addEventListener("click", e => {
    if (_mentionActive &&
        !e.target.closest("#mentionDropdown") &&
        e.target.id !== "chatInput") {
      _closeDropdown();
    }
  });
}

_initMention();
