#!/usr/bin/env python3
"""Build an immutable epoch 64 on top of epoch 63 (notification popup reads, Dec 26).

Omar's model: an unread notification keeps showing on every open until the user
acts on it, and a repeat open must cost zero Firestore reads.

js/app/b-fcm-notif.js — the in-app notification listener used to deliver every
unread fcmNotifications document on each open (up to 20 reads) and mark it read on
delivery, so the popup appeared once and the same document was read again whenever
the read-write failed or another device had not seen it. Now:
  • a genuinely new notification is read once, stored on the device
    (localStorage fcmPending:<uid>, capped at 20) and shown;
  • every later open replays the stored copy as the popup with zero reads;
  • the stored copy is dropped and the document marked read only when the user acts
    (taps the banner to open the card, or closes it); the 6-second auto-hide is not
    an action, so it comes back next open;
  • the listener adds where("createdAt", ">", lastSeenOnThisDevice)
    (localStorage fcmSeen:<uid>) so only genuinely new documents are read; the very
    first open on a device keeps the old unfiltered query, so documents without a
    createdAt are still delivered once.
New composite index fcmNotifications(recipientUid, read, createdAt) — created in the
live project before this release and mirrored in firestore.indexes.json.

js/quick-notifications.js — the same model for the quick-notification modal: the item
is stored on the device when it arrives (not only when it is closed), so a popup the
user ignored or never dismissed comes back on the next open with zero reads until it
is dismissed.

No rule change, no data change. Rollback: epoch 63."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 63, 'parent must be epoch 63'
patches = [
    'js/app/b-fcm-notif.js',
    'js/quick-notifications.js',
    'tests/quick-notifications-reads.test.cjs',
    'firestore.indexes.json',
]
identity = {'kind': 'fcm-notification-device-cache', 'parent': parent,
            'patches': {p: sha((root / p).read_bytes()) for p in patches}}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation
expected = {p.relative_to(root / 'release' / parent): p.read_bytes()
            for p in (root / 'release' / parent).rglob('*') if p.is_file()}
expected.update({Path(p): (root / p).read_bytes() for p in patches})
if dest.exists():
    actual = {p.relative_to(dest): p.read_bytes() for p in dest.rglob('*') if p.is_file()}
    if actual != expected:
        raise RuntimeError('Existing immutable generation failed integrity check')
else:
    dest.mkdir(parents=True)
    for p, data in expected.items():
        q = dest / p
        q.parent.mkdir(parents=True, exist_ok=True)
        q.write_bytes(data)
manifest = json.loads((root / 'manifests' / f'{parent}.json').read_text())
manifest.update(generation=generation, derivedInput=identity)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=64, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 64, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
