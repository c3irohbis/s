# NEW-CARD-MASTER-GUIDE

Single source of truth for adding a card to منتدى الجامعة (repo `c3irohbis/s`).

Written 2026-12-13 against epoch 52, generation `afb5e48307dffd99e74d66193e28cbaab0249ccf8c6801623bd39d5753ab202f`. Every path and line number below was read from that tree. Line numbers in `release/<generation>/index.html` are stable because a release folder is immutable; line numbers in `js/`, `worker/` and `css/` move as the code changes, so re-check them before quoting this file.

## 0. What the other guides own

| File | Owns | Read it for |
| --- | --- | --- |
| `SUPABASE-NEW-CARD-GUIDE.md` | the server side of a Supabase card: SQL files, RPC rules, route file, flags, Firestore rule fence, release build | writing `worker/<card>.sql` and `worker/<card>-routes.js` |
| `FORUM-NEW-CARD-GUIDE.md` | the Firestore unread-badge gate (`forumMeta`, `cardReads`, `SOURCES`, indexes) | only for a card whose data stays in Firestore |
| `FORUM-CARDS.md` | the tile: markup, order, color, glow | placing and coloring the card |
| `DESIGN-SYSTEM.md` | theme tokens (`--t-*`, `--glass-a`) and light mode | any CSS the card ships |
| `docs/DIRECT-BUILD.md` | the generated entry document (`index.html`, `direct-entry-bridge.js`, `firebase-messaging-sw.js`, `offline-release.json`) | shipping anything that changes `index.html` |

When two of them disagree with this file, this file wins on which path to take and what has to be registered, and they keep their own detail. This file does not replace them: a card still needs the SQL and RPC rules from the Supabase guide and the tile rules from the cards guide.

Current state at the time of writing, so you can tell stale advice from live advice:

- `CARD_KEYS` holds 14 keys (`worker/bliss-gateway.js:41`).
- `CARDS` (the generic mirror registry) holds `news` only (`worker/bliss-gateway.js:609`).
- `CGW_CARDS` (the generic mirror client registry) holds `news` only (`js/card-gateway.js:21`).
- `SOURCES` holds 11 badge entries (`js/forum-badges.js:25`).
- 3 release epochs are kept: the live one and the two before it (`release/`, `manifests/`).

## 1. Pick the runtime path

There are two ways a card can get its data through the gateway, and they are not interchangeable.

### A. Own routes: `/v1/<card>/<op>` (this is the default, and almost always the answer)

The card has its own route file (`worker/news-routes.js`, `worker/lectures-routes.js`, ...), its own dispatch line in the gateway (`worker/bliss-gateway.js:1298`), and one RPC per operation. Supabase is the system of record: the browser writes through the Worker, the RPC validates authority and writes the row.

What you get:

- Any operation shape you need: list with a cursor, mutate, badge, read receipt, prefs, inbox, per-user tables, owner-only tables. `news` uses six ops (`worker/news-routes.js:15-24`).
- Per-user state (read receipts, preferences, inbox rows) with no Firestore involvement at all.
- No response cache: the route file sets `Cache-Control: no-store` (`worker/news-routes.js:3`), so a write is visible on the next read. The realtime signal (`<card>_signal`, `worker/news.sql:30-38`) is what pushes other tabs to refetch.
- A clean flag: `enabled: flags.<card> === 'supabase'` decides whether the route answers (`worker/bliss-gateway.js:1298`), and a disabled route answers `503 <card>-disabled` before it touches the database (`worker/news-routes.js:5`).
- A real badge: the badge RPC returns a count, the client dispatches a `<card>-badge` event, and `js/forum-badges.js` renders it (`js/news-notifications.js:10`, `js/forum-badges.js:420-427`).

What it costs you: one route file, one dispatch line, one `ROUTES` line per op, one SQL file with its RPCs, and a client/feed pair on the browser side.

### B. Generic mirror: `/v1/cards/{card}/content|sync|reconcile|shadow`

This is the phase 3.0 migration bridge, not a general card mechanism. The Worker matches `^/v1/cards/([A-Za-z]+)/(content|sync|reconcile|reconcile/fix|shadow)$` (`worker/bliss-gateway.js:1224`), requires the card to be registered in `CARDS` (`:609`, otherwise `404 unknown-card` at `:1227`), and reads the mirrored rows out of the Supabase table `card_items` (`sbGetCardItems`, `:658`).

How it works: Firestore stays the write source, the owner calls `POST /v1/cards/{card}/sync` and the Worker copies Firestore documents into `card_items` through `upsert_card_item` (`handleCardSync`, `:853`; `sbUpsertCardItem`, `:679`). Reads are open to any signed-in user and cached for 60 seconds in `caches.default` with an ETag (`handleCardContent`, `:783`; `CARD_LIMITS.CACHE_TTL_S`, `:604`).

Its limits, all structural:

- Reads only. Every op except `content` is owner-only (`worker/bliss-gateway.js:1322`), so a student can never write through this path.
- One flat collection per card. There is no place for per-user rows, so no read receipts, no prefs, no inbox, no per-student records.
- Shape is fixed at migration time by `decode`/`hashOf`/`toClient` in `CARDS` (`:609-660`), and any unknown field rejects the whole document.
- 500 items per world (`CARD_LIMITS.MAX_ITEMS`, `:601`), 512 KB response cap (`:602`).
- The source of truth is still Firestore, so every sync run spends Firestore reads, and data is stale between syncs.
- It has been superseded where it was used: `news` is fully cut over, and the generic route now answers `410 legacy-news-disabled` whenever the news flag is `supabase` (`worker/bliss-gateway.js:1303-1306`).

### Verdict

Use **A (own routes)** for every new card. Use **B** only to finish a migration of a collection that already lives in Firestore and cannot move yet, and only with the flag ladder (`shadow`, `gateway-owner`, `gateway`) that the Supabase guide describes. Starting from nothing, B gives you nothing that A does not, and it locks out per-user features and adds Firestore reads.

| Question | A: own routes | B: generic mirror |
| --- | --- | --- |
| Where the data lives | Supabase tables | Firestore, mirrored into `card_items` |
| Can students write | yes, through RPC | no, owner sync only |
| Per-user state | yes | no |
| Unread badge | badge RPC + event | none (needs the Firestore gate, see `FORUM-NEW-CARD-GUIDE.md`) |
| Response cache | none (`no-store`) | 60 s `caches.default` + ETag |
| Firestore reads per use | zero | sync runs (owner), plus whatever the browser still listens to |
| Items per world | your SQL decides | 500 |
| Rollback | flip the flag to `firebase` | flip the flag to `firebase` |

## 2. Registration points, all of them, one table

Layer names: **W** = Worker, **B** = browser module, **M** = markup or generated document, **D** = design.

| # | Where | Layer | What it does | Touch it when | If you forget it |
| --- | --- | --- | --- | --- | --- |
| 1 | `worker/bliss-gateway.js:41` `CARD_KEYS` | W | the flag keys `readFlags` builds (`:135-143`) and `/v1/config` publishes (`:1349-1357`) | always | your key never appears in the flags map, `flags.<card>` stays `'firebase'`, `enabled` is false and every request answers `503 <card>-disabled`, even after you set the KV flag |
| 2 | `worker/bliss-gateway.js:1209` `ROUTES` | W | the `"METHOD /path"` allowlist checked before the token (`:1229-1234`) | every op you expose | the request dies with `404 not-found` before auth, which looks like a typo in the URL |
| 3 | `worker/bliss-gateway.js:1298` dispatch | W | `if (url.pathname.startsWith('/v1/<card>/'))` builds `{enabled, rpc}` and calls your handler | always | nothing routes to your handler; the request falls through to the admin block or 404 |
| 4 | `worker/bliss-gateway.js:609` `CARDS` | W | generic-mirror registry: `col`, `worldScoped`, `decode`, `hashOf`, `toClient` | only for path B | `404 unknown-card` (`:1227`), the key never reaches the database |
| 5 | `js/card-gateway.js:21` `CGW_CARDS` | B | generic-mirror client registry: field caps, item shape check, Firestore-shaped wrapper | only for path B | `CardGateway.isRegistered(key)` is false (`:171-172`), so `js/app/p-content-loaders-forum.js:147` silently keeps the Firestore listener: the card works, keeps spending Firestore reads, and gives you no error |
| 6 | `js/forum-badges.js:25` `SOURCES` | B | badge registry: `iconClass` is how the badge finds the tile (`:162-165`), `key` is the `cardReads`/`forumMeta` key, plus `col`/`timeField`/scope | always, even for a Supabase card | no badge on the tile and no count in the forum tab badge (`_renderNav`, `:174-182`); for a Supabase card the `col`/`timeField` fields are inert but the entry is still needed for `iconClass` |
| 7 | `js/forum-badges.js:127` `_FLAG_BY_KEY` | B | maps a `SOURCES` key to its `__BLISS_<CARD>_MODE` literal, read by `_cardUsesFirebase` (`:128-133`) | always, for a Supabase card | a missing entry makes `_cardUsesFirebase` return true, so `_scopeNeedsGate` (`:134-136`) keeps the `forumMeta` gate listener alive (`:472-473`) for a card that has no Firestore collection: Firestore reads for nothing |
| 8 | `js/forum-badges.js:420-427` badge listeners | B | `window.addEventListener('<card>-badge', ...)` writes `_counts[key]` and re-renders | always, for a Supabase card | the count your RPC computed never reaches the tile; the badge stays empty even though the network shows the call |
| 9 | `js/<card>-config.js` (e.g. `js/news-config.js:2-3`) | B | `window.__BLISS_<CARD>_MODE` and the public Supabase anon key | always | `enabled()` in the client returns false (`js/news-client.js:23`), the feed never runs, and `_cardUsesFirebase` reads the undefined literal as Firebase |
| 10 | `release/<generation>/index.html` script and style lines (e.g. `:98` for `css/forum-cards-colors.css`, `:102-104` for the news config/client/feed) | M | loads the config, client and feed | every new browser file | the module never loads, `window.<Card>API` is undefined, the card opens empty or throws; `tests/split-integrity.test.cjs:9-13` only catches a tag pointing at a file that does not exist, not a missing tag |
| 11 | `lazy-sections.js:3-11` | M | registers an overlay module (`window.<Module>.open`) that loads its JS and CSS on first use | only if the card is an overlay, not an in-page list | the tile's `onclick="window.<Module> && window.<Module>.open()"` does nothing, with no console error: a dead tile |
| 12 | tile markup in `release/<generation>/index.html:428-433`, content panel at `:520-523` | M | the tile itself (`forum-card-icon--<key>`), plus the `tab-<card>-content` panel for an in-page list | always | no tile on the forum screen, so the feature is unreachable and the badge has nowhere to render |
| 13 | `css/forum-cards-colors.css:9-14` (pattern) | D | icon gradient and `:has()` glow, one block per card | always | the tile renders with the default icon background and no glow, which breaks `FORUM-CARDS.md` rule 3 |
| 14 | `js/notif-settings.js:7` `NS_KEYS` | B | notification preference keys, and the branches that route prefs to Supabase instead of Firestore (`:48-50`, `:100-102`, `:140-150`) | only if the card has a notification toggle | no toggle for your card, and the Firestore pref payload path may write a store your card no longer reads |
| 15 | `js/app/q-add-content.js:24` | B | owner add form: routes `news`/`lectures`/`exams`/`sections` to their Supabase `add`, everything else to Firestore `addDoc` | only if the card has an owner add form | the owner's new item lands in Firestore while the card reads Supabase, so it never appears |

Three rules that keep this table from growing:

- One key, spelled the same everywhere. `news` is `news` in `CARD_KEYS`, in the route prefix, in `SOURCES.key`, in `__BLISS_NEWS_MODE`, in the icon class `forum-card-icon--news`, and in the event `news-badge`. The one exception is `sheets`, whose badge key is `sheetaty` and whose event is `sheets-badge`; do not copy that inconsistency.
- Never change a key after release. `cardReads/<key>` and the `localStorage` state are keyed by it (`js/forum-badges.js:186-200`).
- Never add a second listener or a second badge mechanism. One event per card, handled in the block at `js/forum-badges.js:420-427`.

## 3. The lifecycle, end to end

### 3.1 SQL: tables and RPCs

One file per card, `worker/<card>.sql`, pasted into the Supabase SQL editor and run once. There is no migration tool in the repo. `worker/news.sql` is the fullest example.

The pattern, in order:

1. Tables named `<card>_<thing>`. Every content row carries `world_id text not null check (world_id ~ '^(is|lt|th|ba)_[1-4]$')` (`worker/news.sql:3`).
2. Locks on every table: `enable row level security`, then `revoke all ... from public, anon, authenticated, service_role` (`worker/news.sql:21-28`). All access goes through RPCs, never table grants.
3. RPCs named `<card>_<op>`, `security definer`, `set search_path=pg_catalog,public,pg_temp`, each opening with an authority read from `public.app_authority` through `public.authority_current` (`worker/authority.sql:37`). `news` wraps that in `news_world` to pin the world too (`worker/news.sql:39-44`), then raises `authority-denied` or `invalid-world`.
4. Validation inside the function, not only in the Worker: id format, title length, world, revision (`news_mutate`, `worker/news.sql:63-99`).
5. An audit row per mutation (`<card>_audit`, `worker/news.sql:20`).
6. Idempotency: a `<card>_requests` table keyed by `(uid, request_id)` storing the signature and the result, so a retried mutation returns the stored result instead of applying twice (`worker/news.sql:19`, used at `:71-79`).
7. Read receipts: `<card>_reads` keyed `(uid, world_id)` plus short-lived view tickets in `<card>_views`, so a receipt can only be marked against a page the server just served (`worker/news.sql:9`, `:18`, badge function at `:101`).
8. Per-user prefs and inbox when the card notifies (`<card>_prefs` at `:10`, `<card>_inbox` at `:11-17`).
9. A constant signal row, `<card>_signal` with `id integer primary key check(id=1)`, no real data in it, updated after every mutation, with a guard that the realtime publication contains exactly that one table (`worker/news.sql:30-38`).
10. Grants last: `revoke all on function ... from public, anon, authenticated;` then `grant execute ... to service_role;` (`worker/news.sql:141-143`).

### 3.2 Worker: route file and dispatch

`worker/<card>-routes.js` exports `handle<Card>(request, env, user, {rpc, enabled})`. `worker/news-routes.js` is the smallest complete example, and its order is the contract:

1. Method check (`:4`).
2. Fail closed when disabled (`:5`): `503 <card>-disabled`, before any database call.
3. Read the body with a byte cap and a timeout: 64 KB and 3 s, streamed, rejecting a non-object JSON body (`:6-10`).
4. One RPC per op, with `p_uid: user.sub` from the verified Firebase JWT. Never take a uid from the request body (`worker/news-routes.js:1`).
5. Success envelope `{source:'supabase', complete:true, data}` (`:25`). The client refuses anything else.
6. Fixed error translation: `authority-denied` to 403, `invalid-*` to 400, `conflict` to 409, body timeout to 408, everything else 503 (`:26`).

Then in `worker/bliss-gateway.js`: the import (`:10`), the dispatch block (`:1298`) with `enabled: (await readFlags(env)).<card> === 'supabase'` and an `rpc` wrapper that turns a non-ok Supabase response into a thrown `<card>-backend`, the `ROUTES` lines (`:1209-1219`), and the key in `CARD_KEYS` (`:41`). Deploy the Worker, and set the KV `flags` entry to `supabase` only after the SQL and the browser side are live.

### 3.3 Browser: config, client, feed

1. `js/<card>-config.js`: the mode literal and the public anon key (`js/news-config.js:2-3`). The anon key is meant to be public; it can only read the constant signal row.
2. `js/<card>-client.js`: the transport. `request(op, {method, body, world, cursor})` attaches the Firebase token, aborts after 15 s, re-checks the account after every await (`<card>-account-changed`), rejects any envelope that is not `{source:'supabase', complete:true, data}`, and exposes `window.<Card>API = {request, subscribe, enabled}` (`js/news-client.js:4-23`). `subscribe` opens the Realtime websocket on the signal table only, disconnects while the tab is hidden, reconnects on `online` (`:12-22`).
3. `js/<card>-feed.js`: the view. `sync()` is idempotent per `(uid, world)` and stops when the panel is not visible (`js/news-feed.js:19`); `load()` renders a page and marks the read with the server-issued view token (`:15`); `add()` is idempotent by content signature and request id (`:20`); the module exports `{sync, stop, add, refresh}` (`:22`).
4. `js/<card>-notifications.js` when the card notifies: `refresh()` fetches badge, inbox and prefs in one `Promise.all`, dispatches `<card>-badge` and `<card>-inbox`, shows an in-app banner, and claims an OS notification only when `Notification.permission === 'granted'` and the service worker is ready (`js/news-notifications.js:7-19`).

There is no server push sender in this repo. The inbox plus claim pattern above is what the repository contains: the notification is shown by the open page through the service worker. Do not describe a new card as having push unless you build and verify that path separately.

### 3.4 Tile and design

Tile markup, one block per card, inside the forum grid (`release/<generation>/index.html:428-433`):

```html
<div class="forum-section-card" onclick="openForumSection('tab-<card>','tab-<card>-content')">
  <div class="forum-card-icon forum-card-icon--<key>"><i class="fa-solid fa-ICON"></i></div>
  <div class="forum-card-title">العنوان</div>
  <div class="forum-card-sub">وصف قصير</div>
</div>
```

Placement, order and the icon class are `FORUM-CARDS.md` rules. Color and glow go in `css/forum-cards-colors.css` only: one gradient block plus one `:has()` glow block (`:9-14` is the pattern), never in the module's own CSS. Everything else uses the theme tokens: `var(--t-bg)`, `var(--t-card)`, `var(--t-border)`, glass surfaces as `rgba(var(--t-bg-rgb), var(--glass-a))`, text as `var(--text)` / `var(--muted)`. No hex colors for surfaces, no `!important`, no `style="color:..."` inside the tile.

If the card is an overlay rather than an in-page list, register the module in `lazy-sections.js:3-11` and skip the `tab-<card>-content` panel.

### 3.5 Badge and notifications

Two badge systems exist, and a new card uses the first:

- **Supabase badge (use this).** The badge RPC counts rows newer than the user's `last_seen_at` (`worker/news.sql:101-109`); the client calls it on login, on world change, on `online`, and on the realtime signal, then dispatches `<card>-badge` with `{uid, world, count}`. `js/forum-badges.js:420-427` stores the count and re-renders the tile and the forum tab badge.
- **Firestore gate (only for a card that stays on Firestore).** `forumMeta/{worldId}` stamps, `cardReads/{key}`, and `getCountFromServer`. That is the whole of `FORUM-NEW-CARD-GUIDE.md`, and its section 4 cost model applies only there.

Do not mix the two for one card. `_cardUsesFirebase` (`js/forum-badges.js:128-133`) is the switch: if the mode literal is not `firebase`, the gate listener is never installed for that card.

### 3.6 Caching

| Layer | Setting | Where |
| --- | --- | --- |
| Worker response cache | 60 s + ETag, `caches.default`, generic path only | `worker/bliss-gateway.js:783-843`, `CARD_LIMITS.CACHE_TTL_S` `:604` |
| Own-route responses | `Cache-Control: no-store` | `worker/news-routes.js:3` |
| `/v1/config` | 60 s + ETag, 304 on `If-None-Match` | `worker/bliss-gateway.js:1353-1357` |
| Browser config cache | `sessionStorage`, 60 s | `js/card-gateway.js:15`, `:57` |
| Browser circuit breaker | 60 s per card after a gateway failure | `js/card-gateway.js:17`, `:75-77` |
| Badge count cache | 12 h for a saved count, Firestore gate only | `js/forum-badges.js:57` (`POS_MAX_AGE`) |
| Offline | release epoch + `offline-release.json` + service worker | `docs/DIRECT-BUILD.md`, `scripts/build-direct.py` |

A card's data is not cached anywhere else: the feed refetches on open, and the realtime signal makes other tabs refetch. That is deliberate (decision D9=A, `js/card-gateway.js:5-7`): no polling while the card is open.

### 3.7 What runs on login, and what runs on open

On login and on every world or account change:

1. `js/forum-badges.js` boots (`:448`) and, for each scope, installs a `forumMeta` gate listener only if some card in that scope still uses Firestore (`:472-473`). With every card on Supabase, that is zero Firestore reads.
2. Your card's notification module syncs (`js/news-notifications.js:22`, an 800 ms poll of the account/world signature) and issues badge, inbox and prefs in one `Promise.all` (`:7-10`). That is 3 requests per world, not per card: do not add a fourth.
3. Nothing else. The feed does not load on login.

On opening the card:

1. The tile's `onclick` runs `openForumSection` (in-page list) or `window.<Module>.open()` (overlay).
2. `sync()` starts the feed for the current `(uid, world)` (`js/news-feed.js:19`) and `load()` fetches one page (`:15`).
3. The read receipt is posted with the view token from that same response, and `<card>-read` is dispatched so the badge can drop.
4. Closing the card calls `stop()` and unsubscribes from the realtime channel.

## 4. The read-cost contract

The reason this system exists is the Firestore read quota. A new card must not add Firestore document reads. Concretely:

| What happens | Firestore | Supabase |
| --- | --- | --- |
| Login, every card on Supabase | 0 for cards (auth and chat have their own budget) | 3 requests: badge, inbox, prefs |
| Login, one card still on `firebase` | 1 gate read + 2 per changed card (`FORUM-NEW-CARD-GUIDE.md` section 4) | 0 |
| Open a card | 0 | 1 page read + 1 read-receipt write |
| Owner publishes | 0 | 1 mutate RPC, 1 signal update, inbox rows for recipients |
| Someone else publishes (other tab, other device) | 0 | 1 realtime signal event, then one refetch per open card |
| Owner sync on the generic path | 1 read per document, every sync | 1 upsert per document |

Rules that keep it true:

- No `onSnapshot` or `getDocs` on your card's data anywhere except the card's own feed, and only while the card is open.
- Never add a card to `SOURCES` without its `_FLAG_BY_KEY` entry. That pair is what keeps the gate listener off.
- Never write `forumMeta` yourself and never compute a badge from a collection scan. Use the badge RPC.
- Never write to Firestore and read from Supabase. That is the failure mode where the owner's item never appears (`js/app/q-add-content.js:24` is where that routing decision lives).
- No per-card polling on login. One badge call per card per world change is the budget; the realtime signal keeps you fresh after that.
- Supabase has limits too (Free plan). Spending Supabase requests instead of Firestore reads is the trade, not a free lunch.

## 5. Testing and shipping

### 5.1 Unit test

Add `tests/<card>.test.cjs` with `node:test` in a `vm` sandbox and a fake `window`/`fetch`, the way `tests/card-gateway.test.cjs:1-30` does. Cover at least: the disabled path returns `503` and issues no request; a malformed envelope is rejected; a world or account change mid-flight is discarded; an authority-denied response surfaces as 403; a read receipt is only sent with a server token.

Run the suite with `node --test tests/*.test.cjs`.

Measured on 2026-12-13 with Node 22.24.0 on a clean clone of `433ceeb`: 384 tests, 320 pass, 54 fail, 10 skipped. The same 54 failures appear on the parent commit `2ca5efc`, so they are pre-existing and not caused by a new card; they sit in the news and instructions `vm` tests. Judge your card by its own test file and by whether you changed the failure count, not by expecting a green run. (`docs/DIRECT-BUILD.md` says "128 tests", which is stale.)

Two other suites police registration for you:

- `tests/split-integrity.test.cjs:9-13` fails if any local `script`/`link` in `index.html` points at a file that does not exist.
- `tests/badge-order.test.cjs:3` pins the `orderBy(timeField, 'desc')` shape of the Firestore count query, so a Firestore card keeps using the feed indexes.

### 5.2 Visual and theme checks

- The tile opens the card, and the glow does not eat the click (`pointer-events: none` in the `::after` block).
- Dark and light mode both render, with the light lock on and off. Tokens only, per `DESIGN-SYSTEM.md`: no fixed surface colors, and no light text without an `html.theme-light` counterpart.
- RTL layout, and the card sits after the last card and before the portal card (`grid-column:1/-1`).
- The badge appears, clears on open, and stays cleared after a refresh.

### 5.3 Live checks

Signed in as a student and as the owner, on the published site, with the Network tab filtered:

- Every request for the card goes to `/v1/<card>/...` and returns `{source:'supabase', complete:true}`.
- Zero requests to `firestore.googleapis.com` for the card's collections. One `/v1/config` per session is normal.
- Badge: publish as the owner in another account; the student's tile shows a count; opening clears it; a refresh keeps it cleared.
- Writes: student create where students may create, owner-only create where only the owner may, and a rejected write returns 403 rather than a silent success.
- Offline: the app opens from the cached release, and the card shows its empty or error state instead of stale content.

### 5.4 Build and ship

`index.html` is generated. The served document is built from `release/<parent>/index.html` by `scripts/build-direct.py` (`:7`, `:10`, `:29`), which also writes `direct-entry-bridge.js`, `offline-release.json` and `firebase-messaging-sw.js`. Never hand-edit root `index.html`; a rebuild overwrites it.

The sequence every shipped epoch follows:

1. Source PR: `js/`, `worker/`, `css/`, `tests/`, and the SQL file. No release folders in this PR.
2. Release build: a new `scripts/build-<name>-release.py` modelled on `scripts/build-design-sync-release.py:7-34`. It takes the current `release-channel.json` generation as `parent`, lists the changed root files as `patches`, hashes an identity, writes `release/<generation>/` and `manifests/<generation>.json`, bumps `epoch` in `release-channel.json`, rewrites `/s/release/<generation>/` inside `forum-feed.js` and `notification-permission.js`, then runs `scripts/build-direct.py`.
3. If the card changes `index.html` (tile, script tags), those edits go into that build script's index edit, applied to the parent document, exactly like `edit_index` in `scripts/build-rooms-removal-release.py:12-18`. Then run the builder.
4. Verify: two builds from unchanged inputs must be byte-identical, and the manifest sizes and hashes must match the files on disk.
5. Second PR with the release folder, the manifest and `release-channel.json`, then merge. GitHub Pages serves the new epoch, and the Settings update button picks it up.

### 5.5 Rollback

| Level | Action | Effect |
| --- | --- | --- |
| Whole site | point `release-channel.json` at the previous `generation` and `manifest` (the two before the live one are kept), or restore the previous commit | the site serves the older epoch; the new one stays on disk |
| One card, server | set `"<card>":"firebase"` in the KV `flags` object, or in `FLAGS_DEFAULT` | every `/v1/<card>/` request answers `503 <card>-disabled` and the old code path is what runs |
| One card, browser | set `window.__BLISS_<CARD>_MODE` to `'firebase'` in `js/<card>-config.js` and ship | the client's `enabled()` is false, the feed never starts, and the badge falls back to the Firestore gate |
| One card, data | nothing | data already written to Supabase stays; rollback stops using it, it does not delete it |

Order matters when rolling back a card: browser literal first, then the Worker flag, then the Firestore rules (reopen writes by restoring the previous ruleset number recorded in the Supabase guide, step 5.4). Rolling the flag back before the client would leave the client calling a disabled route.

## 6. From-scratch checklist

Tick in this order. Each line names the thing that proves it.

1. [ ] Pick path A (own routes) unless you are finishing a Firestore migration.
2. [ ] Write `worker/<card>.sql`: prefixed tables, `world_id` checks, RLS + revokes, `<card>_<op>` RPCs opening with `authority_current`, audit rows, request idempotency, read receipts with view tickets, a constant `<card>_signal`, grants to `service_role` only. Run it in the Supabase SQL editor.
3. [ ] Write `worker/<card>-routes.js` as `handle<Card>(request, env, user, {rpc, enabled})`: method check, `503` when disabled, 64 KB / 3 s body, one RPC per op, `{source:'supabase', complete:true, data}`, the fixed error map.
4. [ ] Register it in `worker/bliss-gateway.js`: import (`:10`), `ROUTES` lines (`:1209`), dispatch block (`:1298`), `CARD_KEYS` (`:41`).
5. [ ] Deploy the Worker with the flag still `firebase`, and confirm `/v1/<card>/...` answers `503 <card>-disabled`.
6. [ ] Add `js/<card>-config.js` (mode literal + anon key), `js/<card>-client.js` (request/subscribe/enabled, strict envelope check, account re-check), `js/<card>-feed.js` (sync/load/add/stop), and `js/<card>-notifications.js` if the card notifies.
7. [ ] Add the script and style lines in `release/<generation>/index.html` (pattern at `:98`, `:102-104`). Register the module in `lazy-sections.js:3-11` if it is an overlay.
8. [ ] Add the tile in the forum grid (`:428-433`), after the last card and before the portal card, with `forum-card-icon--<key>` and a color nobody else uses. Add the `tab-<card>-content` panel (`:520-523`) for an in-page list.
9. [ ] Add the gradient and glow block in `css/forum-cards-colors.css` (`:9-14` pattern). No fixed colors anywhere else; tokens only.
10. [ ] Add the `SOURCES` entry (`js/forum-badges.js:25`), the `_FLAG_BY_KEY` entry (`:127`), and the `<card>-badge` listener (`:420-427`).
11. [ ] Add `NS_KEYS` and the pref routing only if the card has a notification toggle (`js/notif-settings.js:7`), and the owner add-form branch only if it has an owner add form (`js/app/q-add-content.js:24`).
12. [ ] Write `tests/<card>.test.cjs`. Run `node --test tests/*.test.cjs` and confirm your file passes and the failure count did not grow.
13. [ ] Check the tile in dark and light mode, the glow's `pointer-events`, RTL, and the badge appearing and clearing.
14. [ ] Flip the flag to `supabase` (KV `flags`) and set the config literal to `'supabase'` together.
15. [ ] Live check as a student and as the owner: requests go to `/v1/<card>/`, zero Firestore reads for the card, writes accepted and rejected correctly, badge behaves.
16. [ ] Build the release epoch with a new `scripts/build-*-release.py`, run `scripts/build-direct.py`, verify byte-identical rebuilds, and ship the release PR.
17. [ ] Record the rollback points: previous generation, previous ruleset number, and the flag values before the flip.
