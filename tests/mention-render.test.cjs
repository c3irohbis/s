const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const channel = JSON.parse(fs.readFileSync(path.join(root, "release-channel.json"), "utf8"));
const rel = path.join(root, "release", channel.generation);
const source = fs.readFileSync(path.join(root, "js/mention-render.js"), "utf8");
const served = fs.readFileSync(path.join(rel, "js/mention-render.js"), "utf8");

function load() {
  const ctx = { globalThis: null };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(source, ctx);   /* no document => only the pure part runs */
  return ctx.__MentionRender;
}
const M = load();
const U = (o) => M.buildIndex(Object.fromEntries(Object.entries(o).map(([uid, name]) => [uid, { data: { name }, ts: 1 }])));
const kinds = (s) => [...(s || [])].map((x) => x.t + ":" + x.v + (x.uid ? "#" + x.uid : ""));

test("served copy equals the reviewed source and index links it once, after mention.js", () => {
  assert.strictEqual(served, source);
  const idx = fs.readFileSync(path.join(rel, "index.html"), "utf8");
  assert.strictEqual(idx.split("js/mention-render.js?v=1").length - 1, 1);
  assert.ok(idx.indexOf("js/mention.js?v=scoped-3") < idx.indexOf("js/mention-render.js?v=1"));
  const root_idx = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(root_idx.includes("js/mention-render.js?v=1"));
});
test("manifest and offline list carry the new file with the right hash", () => {
  const man = JSON.parse(fs.readFileSync(path.join(root, "manifests", channel.generation + ".json"), "utf8"));
  const r = man.resources.find((x) => x.requestKey === "js/mention-render.js?v=1");
  assert.ok(r);
  assert.strictEqual(r.sha256, require("node:crypto").createHash("sha256").update(source).digest("hex"));
  assert.strictEqual(r.size, Buffer.byteLength(source));
  const off = fs.readFileSync(path.join(root, "offline-release.json"), "utf8");
  assert.ok(off.includes("js/mention-render.js?v=1"));
});
test("zero Firestore/network: no imports, no reads, no listeners, no writes", () => {
  assert.ok(!/firebase|firestore|getDoc|getDocs|onSnapshot|setDoc|updateDoc|addDoc|fetch\(|XMLHttpRequest|_getWorldUsers|_getUser|_getAllUsers|localStorage|sessionStorage|import /.test(source));
  assert.match(source, /root\._userCache/);
});
test("mention in text becomes a mention segment for a unique exact name", () => {
  const i = U({ u1: "عمر", u2: "سارة أحمد" });
  assert.deepStrictEqual(kinds(M.segments("أهلا @عمر شكرا", i)), ["text:أهلا ", "mention:@عمر#u1", "text: شكرا"]);
  assert.deepStrictEqual(kinds(M.segments("@عمر", i)), ["mention:@عمر#u1"]);
});
test("multi-word names win over shorter ones; trailing punctuation stays outside", () => {
  const i = U({ u1: "عمر", u2: "عمر ناصر" });
  assert.deepStrictEqual(kinds(M.segments("@عمر ناصر، تعال", i)), ["mention:@عمر ناصر#u2", "text:، تعال"]);
  assert.deepStrictEqual(kinds(M.segments("@عمر!", i)), ["mention:@عمر#u1", "text:!"]);
});
test("same name for two users: no link (safest)", () => {
  const i = U({ u1: "محمد", u2: "محمد" });
  assert.strictEqual(M.segments("@محمد تعال", i), null);
});
test("unknown names and emails stay plain", () => {
  const i = U({ u1: "عمر" });
  assert.strictEqual(M.segments("@مجهول", i), null);
  assert.strictEqual(M.segments("mail me a@عمر or x@y.com", i), null);
  assert.strictEqual(M.segments("@", i), null);
  assert.strictEqual(M.segments("", i), null);
});
test("a longer unknown word is not a partial match", () => {
  const i = U({ u1: "عمر" });
  assert.strictEqual(M.segments("@عمرو جه", i), null);
});
test("normalisation: case, diacritics, alef variants, extra spaces", () => {
  const i = U({ u1: "أحمد   Ali", u2: "Sara" });
  assert.deepStrictEqual(kinds(M.segments("@احمد ali ok", i)), ["mention:@احمد ali#u1", "text: ok"]);
  assert.deepStrictEqual(kinds(M.segments("@SARA", i)), ["mention:@SARA#u2"]);
});
test("several mentions in one message and HTML-looking text is untouched (text nodes only)", () => {
  const i = U({ u1: "عمر", u2: "سارة" });
  assert.deepStrictEqual(kinds(M.segments("@عمر و @سارة <b>x</b>", i)), ["mention:@عمر#u1", "text: و ", "mention:@سارة#u2", "text: <b>x</b>"]);
  assert.match(source, /createTextNode/);
  assert.ok(!/innerHTML/.test(source), "never builds HTML from message text");
});
test("only public chat and rooms; click opens the existing profile modal; no extra listeners on Firestore", () => {
  assert.match(source, /id === "public" \|\| \(typeof id === "string" && id\.indexOf\("room:"\) === 0\)/);
  assert.match(source, /root\.openProfileViewModal\(uid\)/);
  assert.match(source, /getElementById\("chatMessages"\)/);
});
function dom() {
  const mk = (tag) => ({ tag, nodeType: 1, children: [], childNodes: [], _cls: "", isConnected: true,
    setAttribute() {}, closest() { return null; }, querySelectorAll() { return []; },
    appendChild(c) { if (c.tag === "frag") { c.childNodes.forEach((x) => this.appendChild(x)); return c; } this.childNodes.push(c); if (c.tag) this.children.push(c); return c; },
    set className(v) { this._cls = v; }, get className() { return this._cls; } });
  const bubble = (text, reads) => {
    const b = mk("div"); b._t = text; b.firstChild = { nodeType: 3 }; b.childNodes = [b.firstChild];
    b.closest = (sel) => (sel === ".bubble-text" ? b : null);
    Object.defineProperty(b, "textContent", { get() { if (reads) reads.n++; return this._t; }, set(v) { this._t = v; this.childNodes = []; this.children = []; this.firstChild = null; } });
    return b;
  };
  const host = Object.assign(mk("div"), { listeners: {}, qsa: 0, addEventListener(t, f) { this.listeners[t] = f; } });
  host.querySelectorAll = function () { host.qsa++; return host.all || []; };
  let moCb, timers = [];
  const ctx = { document: { head: { appendChild() {} }, createElement: mk, createTextNode: (v) => ({ nodeType: 3, v }), createDocumentFragment: () => mk("frag"), getElementById: () => host },
    MutationObserver: function (f) { moCb = f; this.observe = () => {}; },
    setTimeout: (f) => { timers.push(f); return timers.length; }, clearTimeout() {}, globalThis: null,
    _currentChatId: "public", _userCache: { u1: { data: { name: "عمر" } } }, opened: [], getSelection: () => ({ isCollapsed: true, toString: () => "" }) };
  ctx.openProfileViewModal = (u) => ctx.opened.push(u);
  ctx.globalThis = ctx; vm.createContext(ctx);
  return { ctx, host, bubble, run: () => { while (timers.length) timers.shift()(); }, mo: (recs) => moCb(recs), load: () => vm.runInContext(source, ctx) };
}
test("DOM part: decorates only the new/changed bubble (incremental), leaves others alone", () => {
  const d = dom(); const reads = { n: 0 };
  const old = []; for (let i = 0; i < 2000; i++) old.push(d.bubble("msg " + i, reads));
  d.host.all = old;
  d.load(); d.run();
  assert.strictEqual(d.host.qsa, 1, "exactly one initial scan of the existing chat");
  reads.n = 0;
  const fresh = d.bubble("hi @عمر", reads);
  d.mo([{ type: "childList", target: d.host, addedNodes: [fresh] }]);
  d.run();
  assert.ok(fresh.children.some((c) => c._cls === "mn-link"), "mention span created");
  assert.ok(reads.n < 10, "old bubbles were not re-read, reads=" + reads.n);
  /* the container is the mutation target: it must NOT be searched again (only the added node is) */
  assert.strictEqual(d.host.qsa, 1, "no second walk over the chat container, qsa=" + d.host.qsa);
  for (let k = 0; k < 50; k++) d.mo([{ type: "childList", target: d.host, addedNodes: [d.bubble("plain " + k, reads)] }]);
  d.run();
  assert.strictEqual(d.host.qsa, 1, "50 more messages: still zero extra container walks");
});
test("DOM part: DM chats are never touched; a not-yet-cached name is retried at most 3 times, no reads", () => {
  const d = dom(); d.load(); d.run();
  const b = d.bubble("@مجهول", null);
  d.ctx._currentChatId = "someUid";
  d.mo([{ type: "childList", target: d.host, addedNodes: [b] }]); d.run();
  assert.ok(!b.children.length && b._mnSig === undefined, "DM bubble untouched");
  d.ctx._currentChatId = "room:r1";
  d.mo([{ type: "childList", target: d.host, addedNodes: [b] }]);
  for (let i = 0; i < 10; i++) d.run();
  assert.ok(b._mnTry === 4 && b._mnSig === "@مجهول", "gave up after 3 retries, tries=" + b._mnTry);
  b._t = "@عمر"; d.mo([{ type: "characterData", target: b, addedNodes: [] }]); d.run();
  assert.ok(b.children.some((c) => c._cls === "mn-link"), "edited text is decorated");
});
test("click opens the profile, but not while the user is selecting text", () => {
  const d = dom(); d.load();
  const link = { getAttribute: () => "u1" };
  const ev = (t) => ({ target: { closest: () => link }, preventDefault() { ev.pd = true; }, stopPropagation() {} });
  d.host.listeners.click(ev());
  assert.deepStrictEqual([...d.ctx.opened], ["u1"]);
  d.ctx.getSelection = () => ({ isCollapsed: false, toString: () => "عمر" });
  d.host.listeners.click(ev());
  assert.deepStrictEqual([...d.ctx.opened], ["u1"], "selection active: no navigation");
});
