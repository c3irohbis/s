#!/usr/bin/env python3
"""Build an immutable epoch 63 on top of epoch 62 (quick-notification listener reads, Dec 26).

One read reduction, no rule change, no data change, no new index:

js/quick-notifications.js — the two notification listeners (world + global) used to
deliver the newest 10 documents on every app open, whether or not anything was new:
up to 20 document reads per open per device, the largest single block of the
per-session read budget. Each listener now starts from the newest notification this
device has actually read (localStorage qnSeen:<uid>:global and
qnSeen:<uid>:world:<worldId>), sent as where("createdAt", ">", that moment), so an
open with nothing new returns no documents and costs zero reads while live delivery
of a new notification stays instant. On the very first open of a device the bound is
the account creation time, exactly the cut-off the old client-side filter applied.

"ذكرني" and the close button used to rely on that re-read to show a notification
again next open. They now save the item on the device (localStorage qnRemind:<uid>)
and replay it at the next open with zero reads; "إخفاء" removes it from that list as
before. Same user-visible behaviour, no extra Firestore traffic.

Existing composite indexes quickNotifications(worldId, createdAt desc) and
quickNotifications(audience, createdAt desc) already cover the equality + range +
order shape, and the live rules allow a signed-in user to read notifications of
their own world / global ones, so no index or rule change is needed."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 62, 'parent must be epoch 62'
patches = [
    'js/quick-notifications.js',
    'tests/quick-notifications-reads.test.cjs',
]
identity = {'kind': 'quick-notification-listener-reads', 'parent': parent,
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
channel.update(epoch=63, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 63, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
