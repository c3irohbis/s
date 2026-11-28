/* Minimal in-memory IndexedDB + IDBKeyRange fake for chat-cache tests.
   Supports exactly what js/chat-cache.js uses: open/upgrade, transaction,
   objectStore put/delete/count/index/openCursor with bound ranges and
   next/prev directions. Keys are compared with IndexedDB ordering:
   number < string < array (arrays element-wise, shorter first). */
function makeFakeIDB(opts = {}) {
  const fail = opts.fail || (() => false); // (op) => truthy يجعل العملية تفشل
  const onOp = opts.onOp || (() => {}); // يُستدعى مع كل عملية (لتتبع المحاولات)
  const dbs = new Map();
  const rank = v => Array.isArray(v) ? 2 : typeof v === 'number' ? 0 : 1;
  const cmp = (a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 2) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        const c = cmp(a[i], b[i]);
        if (c) return c;
      }
      return a.length - b.length;
    }
    return a < b ? -1 : a > b ? 1 : 0;
  };
  const inRange = (k, r) => {
    if (!r) return true;
    if (r.lower !== undefined && cmp(k, r.lower) < 0) return false;
    if (r.upper !== undefined && cmp(k, r.upper) > 0) return false;
    return true;
  };
  const pkOf = v => [v.account, v.world, v.id];
  const idxOf = v => [v.account, v.world, v.ts, v.nano ?? 0];
  const keyOf = (store, v) => JSON.stringify(store.keyPath.map(k => v[k]));
  const request = (run, op, txState) => {
    onOp(op);
    const r = { result: undefined, error: null };
    queueMicrotask(() => {
      try {
        if (fail(op)) throw new Error('injected idb failure: ' + op);
        r.result = run(); r.onsuccess && r.onsuccess();
      } catch (e) {
        r.error = e; if (txState) txState.failed = txState.failed || e;
        r.onerror && r.onerror();
      }
    });
    return r;
  };
  const cursor = (store, keyFn, range, direction, txState) => {
    onOp('cursor');
    if (fail('cursor')) {
      const badReq = { result: null, error: null };
      queueMicrotask(() => {
        badReq.error = new Error('injected idb failure: cursor');
        if (txState) txState.failed = txState.failed || badReq.error;
        badReq.onerror && badReq.onerror();
      });
      return badReq;
    }
    const storeMap = store.map;
    const pk = v => store.keyPath.map(k => v[k]);
    const entries = [...storeMap.values()].filter(v => inRange(keyFn(v), range));
    entries.sort((x, y) => cmp(keyFn(x), keyFn(y)) || cmp(pk(x), pk(y)));
    if (direction === 'prev') entries.reverse();
    let i = 0;
    const req = { result: null, error: null };
    const step = () => {
      if (i >= entries.length) { req.result = null; }
      else {
        const v = entries[i++];
        req.result = {
          value: v, key: keyFn(v), primaryKey: pk(v),
          continue() { queueMicrotask(step); },
          delete() { storeMap.delete(keyOf(store, v)); },
        };
      }
      req.onsuccess && req.onsuccess();
    };
    queueMicrotask(step);
    return req;
  };
  const objectStore = (store, txState) => ({
    put: v => request(() => { store.map.set(keyOf(store, v), v); }, 'put', txState),
    get: k => request(() => store.map.get(JSON.stringify(k)), 'get', txState),
    delete: k => request(() => { store.map.delete(JSON.stringify(k)); }, 'delete', txState),
    count: range => request(() => {
      let n = 0;
      for (const v of store.map.values()) if (inRange(pkOf(v), range)) n++;
      return n;
    }, 'count', txState),
    index: () => ({ openCursor: (range, direction) => cursor(store, idxOf, range, direction, txState) }),
    openCursor: (range, direction) => cursor(store, pkOf, range, direction, txState),
  });
  const open = (name, version = 1) => {
    if (!dbs.has(name)) dbs.set(name, { stores: new Map(), version: 0 });
    const db = dbs.get(name);
    const upgrading = version > db.version; // كالمتصفح: الترقية عند تغيّر النسخة فقط
    const req = { result: null, error: null };
    queueMicrotask(() => {
      req.result = {
        objectStoreNames: { contains: n => db.stores.has(n) },
        deleteObjectStore(n) { db.stores.delete(n); },
        createObjectStore(n, opts) { db.stores.set(n, { map: new Map(), keyPath: (opts && opts.keyPath) || ['account', 'world', 'id'] }); return { createIndex() {} }; },
        transaction(s) {
          const st = db.stores.get(s);
          const txState = { failed: null };
          const tx = { objectStore: () => objectStore(st, txState) };
          // فشل أي عملية يُجهض المعاملة كما في IndexedDB الحقيقية
          Object.defineProperty(tx, 'oncomplete', { set(f) {
            setTimeout(() => {
              if (txState.failed) {
                tx.error = txState.failed;
                tx.onabort ? tx.onabort() : (tx.onerror && tx.onerror());
              } else f();
            }, 0);
          } });
          return tx;
        },
        close() {},
      };
      if (upgrading) { db.version = version; req.onupgradeneeded && req.onupgradeneeded(); }
      req.onsuccess && req.onsuccess();
    });
    return req;
  };
  return { open };
}
globalThis.IDBKeyRange = globalThis.IDBKeyRange || { bound: (lower, upper) => ({ lower, upper }) };
module.exports = { makeFakeIDB };
