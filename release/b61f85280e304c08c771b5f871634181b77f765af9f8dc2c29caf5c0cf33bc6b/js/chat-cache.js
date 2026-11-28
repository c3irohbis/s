/* ══════════════════════════════════════════════════════════════
   CHAT CACHE — كاش الشات العام على الجهاز (IndexedDB)
   ▸ الشات العام فقط (chatId === 'public'). لا يُستدعى من أي مسار آخر.
   ▸ كل رسالة تُقرأ من فايربيز تُخزَّن هنا مرة واحدة، وبعدها تُعرض
     من الجهاز بصفر قراءات (إعادة فتح، سكرول، رجوع للتبويب).
   ▸ العزل: المفتاح = [حساب، عالم، رسالة] — حسابان أو عالمان على نفس
     الجهاز لا يمتزجان أبدًا.
   ▸ الفشل آمن: لو IndexedDB غير متاحة (وضع خاص/امتلاء) يرجع null
     ويكمل الشات بالمسار الحي الحالي بدون أي كاش.
   ▸ لا رسائل معلّقة: رسالة createdAt فيها null (لسه لم يؤكدها
     السيرفر) لا تُخزَّن ولا تقدّم المؤشر.
   ══════════════════════════════════════════════════════════════ */

const CHAT_CACHE_DB = "bliss-chat-cache";
const CHAT_CACHE_STORE = "messages";
const CHAT_CACHE_CAP = 2000; // سقف الرسائل لكل (حساب، عالم) — يُحذف الأقدم

/* طابع فايربيز بكامل دقته: ثوانٍ + نانوثانية. التخزين بالمللي وحده يفقد
   النانو، فيختلف مؤشر مُعاد البناء عن الأصلي: startAfter يُعيد صفحات محمّلة،
   ومع >50 رسالة في نفس المللي يعلق اللحاق على صفحة واحدة بلا تقدّم. */
function _tsPair(v) {
  const ms = v.toMillis?.() ?? v.getTime?.() ?? 0;
  const s = typeof v.seconds === "number" ? v.seconds : Math.floor(ms / 1000);
  const n = typeof v.nanoseconds === "number" ? v.nanoseconds : (ms - s * 1000) * 1e6;
  return [s, n];
}

/* تسلسل حقول فايربيز: أي كائن بطابع وقت (toMillis) يتحول لعلامة قابلة للتخزين
   بكامل الدقة، ويرجع عند القراءة كائنًا بنفس الشكل الذي يتوقعه العارض
   (seconds/nanoseconds/toMillis/toDate) حتى تُبنى المؤشرات من الأصل لا من المللي. */
function _ser(v) {
  if (v && typeof v.toMillis === "function") return { __ts: _tsPair(v) };
  if (Array.isArray(v)) return v.map(_ser);
  if (v && typeof v === "object") {
    const o = {};
    for (const k in v) o[k] = _ser(v[k]);
    return o;
  }
  return v;
}
function _deser(v) {
  if (v && typeof v === "object" && v.__ts != null && Object.keys(v).length === 1) {
    // الصيغة الحالية [ثوانٍ، نانو]، والعدد المجرد صيغة قديمة (مللي) تُقبل للقراءة
    const p = Array.isArray(v.__ts) ? v.__ts : [Math.floor(v.__ts / 1000), (v.__ts % 1000) * 1e6];
    const ms = p[0] * 1000 + Math.floor(p[1] / 1e6);
    return { seconds: p[0], nanoseconds: p[1], toMillis: () => ms, toDate: () => new Date(ms) };
  }
  if (Array.isArray(v)) return v.map(_deser);
  if (v && typeof v === "object") {
    const o = {};
    for (const k in v) o[k] = _deser(v[k]);
    return o;
  }
  return v;
}

/* مستند بشكل مستند فايربيز (id + data()) يغذّي نفس مسار العرض الحالي */
function makeCachedDoc(id, serData) {
  let plain = null;
  return {
    id,
    exists: () => true,
    data: () => (plain ||= _deser(serData)),
  };
}

function _reqp(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/* نطاق كل سجلات (حساب، عالم): المصفوفات في ترتيب IndexedDB أكبر من النصوص،
   فيغطي الطرف العلوي [a,w,[]] أي مفتاح يبدأ بـ [a,w] */
const _worldRange = (account, world) =>
  IDBKeyRange.bound([account, world], [account, world, []]);

async function _open(idb) {
  const req = idb.open(CHAT_CACHE_DB, 3);
  req.onupgradeneeded = () => {
    const db = req.result;
    // نسختا 1 و2 لم تصلا أجهزة المستخدمين: ts بات Math.floor(ms) ليطابق
    // toMillis المُعاد بناؤه: يُحذف المخزن ويُعاد بناؤه — كاش، يُملأ من فايربيز
    if (db.objectStoreNames.contains(CHAT_CACHE_STORE)) db.deleteObjectStore(CHAT_CACHE_STORE);
    const s = db.createObjectStore(CHAT_CACHE_STORE, { keyPath: ["account", "world", "id"] });
    // ترتيب الفهرس = ترتيب فايربيز تمامًا: (createdAt كامل الدقة، ثم المعرّف
    // ككسر تعادل ضمني في مفتاح IndexedDB المركّب)
    s.createIndex("byWorldTs", ["account", "world", "ts", "nano"]);
  };
  return await _reqp(req);
}

function _cursorCollect(store, indexName, range, direction, filter, n) {
  return new Promise((resolve, reject) => {
    const out = [];
    const src = indexName ? store.index(indexName) : store;
    const req = src.openCursor(range, direction);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor || out.length >= n) return resolve(out);
      const v = cursor.value;
      if (!filter || filter(v)) out.push(v);
      cursor.continue();
    };
  });
}

async function _save(idb, account, world, docs, cap) {
  const db = await _open(idb);
  try {
    const tx = db.transaction(CHAT_CACHE_STORE, "readwrite");
    const store = tx.objectStore(CHAT_CACHE_STORE);
    let wrote = 0;
    for (const d of docs) {
      const data = d.data();
      const c = data?.createdAt;
      const ts = c?.toMillis?.() ?? c?.getTime?.();
      if (ts == null) continue; // رسالة معلّقة لا تُخزَّن
      // toMillis الحقيقي كسرّي (seconds*1000 + nanoseconds/1e6): يُخزَّن
      // Math.floor حتى يطابق الحقل ما تبنيه الاستعلامات من الرسائل المستعادة
      store.put({ account, world, id: d.id, ts: Math.floor(ts), nano: _tsPair(c)[1], data: _ser(data) });
      wrote++;
    }
    if (wrote) {
      const count = await _reqp(store.count(_worldRange(account, world)));
      let extra = count - (cap || CHAT_CACHE_CAP);
      if (extra > 0) {
        const idx = store.index("byWorldTs");
        await new Promise((resolve, reject) => {
          const req = idx.openCursor(_worldRange(account, world), "next"); // الأقدم أولًا
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const cursor = req.result;
            if (!cursor || extra <= 0) return resolve();
            cursor.delete();
            extra--;
            cursor.continue();
          };
        });
      }
    }
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function _loadTail(idb, account, world, n) {
  const db = await _open(idb);
  try {
    const store = db.transaction(CHAT_CACHE_STORE, "readonly").objectStore(CHAT_CACHE_STORE);
    const recs = await _cursorCollect(store, "byWorldTs", _worldRange(account, world), "prev", null, n);
    return recs.reverse().map(r => makeCachedDoc(r.id, r.data)); // تصاعدي بالوقت
  } finally {
    db.close();
  }
}

async function _loadOlder(idb, account, world, beforeTs, beforeNano, beforeId, n) {
  const db = await _open(idb);
  try {
    const store = db.transaction(CHAT_CACHE_STORE, "readonly").objectStore(CHAT_CACHE_STORE);
    // الطرف العلوي بكامل الدقة: [a,w,ms] وحده أقصر من مفاتيح الفهرس الرباعية
    // فيستبعد كل رسائل المللي الحدي حتى الأقدم من المؤشر
    const range = IDBKeyRange.bound([account, world], [account, world, beforeTs, beforeNano]);
    // يُبقى فقط ما هو أقدم فعلًا من المؤشر: يُستبعد نفس المللي بنانو أكبر،
    // ونفس النانو بمعرّف >= معرّف المؤشر (المؤشر وما بعده محمّلان أصلًا)
    const keep = r => !(r.ts === beforeTs &&
      ((r.nano ?? 0) > beforeNano || ((r.nano ?? 0) === beforeNano && r.id >= beforeId)));
    const recs = await _cursorCollect(store, "byWorldTs", range, "prev", keep, n);
    return recs.reverse().map(r => makeCachedDoc(r.id, r.data));
  } finally {
    db.close();
  }
}

async function _remove(idb, account, world, id) {
  const db = await _open(idb);
  try {
    const store = db.transaction(CHAT_CACHE_STORE, "readwrite").objectStore(CHAT_CACHE_STORE);
    await _reqp(store.delete([account, world, id]));
  } finally {
    db.close();
  }
}

let _singleton = null;

/* الواجهة الوحيدة. idb للاختبارات فقط — الإنتاج يستخدم indexedDB العامة. */
function openChatCache(idb) {
  const explicit = !!idb;
  idb = idb || (typeof indexedDB !== "undefined" ? indexedDB : null);
  if (!idb) return Promise.resolve(null);
  if (!explicit && _singleton) return _singleton;
  const api = {
    saveDocs: (account, world, docs, cap) => _save(idb, account, world, docs, cap),
    loadTail: (account, world, n) => _loadTail(idb, account, world, n),
    loadOlder: (account, world, beforeTs, beforeNano, beforeId, n) => _loadOlder(idb, account, world, beforeTs, beforeNano, beforeId, n),
    remove: (account, world, id) => _remove(idb, account, world, id),
  };
  // تأكد أن القاعدة تفتح فعلًا قبل إرجاع الواجهة، وإلا المسار بدون كاش
  const p = _open(idb).then(db => { db.close(); return api; }).catch(() => { if (_singleton === p) _singleton = null; return null; });
  if (!explicit) _singleton = p;
  return p;
}

export { openChatCache, makeCachedDoc, CHAT_CACHE_CAP };
