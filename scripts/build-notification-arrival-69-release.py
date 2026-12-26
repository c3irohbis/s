#!/usr/bin/env python3
"""Build an immutable epoch 69 on top of epoch 68 (banner + list + badge on arrival, Dec 26).

Omar's model: a notification list with an unread badge instead of one popup at a time.
Epoch 64-67 built that list, but the arrival path missed it: in js/app/b-fcm-notif.js
_fcmShow() called the module-local showInAppNotif, while notif-panel.js installs its
"also add to the panel list" hook on window.showInAppNotif. A module-local call never
reaches a window property, so every genuinely new notification (including each unread
one delivered at login) rendered as the old banner only, was stored on the device
(fcmPending:<uid>) and reached the list and the badge only on the NEXT page load.

Now _fcmShow() adds the notification to the panel list and the badge first
(window._npAddNotif, same copy already in hand, zero extra reads) and returns; the
banner stays only as a fallback when the panel is not available.

No rule change, no data change. Rollback: epoch 68 (3011c4b); epoch 67 (3b80aaf) also kept."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 68, 'parent must be epoch 68'
patches = [
    'js/app/b-fcm-notif.js',
]
identity = {'kind': 'notification-arrival-banner-and-list', 'parent': parent,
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
channel.update(epoch=69, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 69, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
