#!/usr/bin/env python3
"""Build an immutable epoch 112 on top of epoch 111 (notifications: emoji swept out for good, Dec 26).

Epoch 111 took the notification sheet to the logout button's glass and removed the emoji from the
panel's icon map and settings rows. This epoch clears what still leaked: the in-app banner's nine
type icons and its DM / mention / reply titles, the four content-notification titles in
q-add-content.js, and any emoji already sitting in notifications stored on the device (title and body
are stripped at render in both the panel and the banner). Empty icon slots are hidden, and the panel
no longer prints "undefined" where an icon used to be.
Rollback: epoch 111 (aed826b), 110 (bdd9d0c), 109 (8642ef3).
"""














from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 111, 'parent must be epoch 111'
patches = ['theme/bliss-theme.css', 'js/app/b-fcm-notif.js', 'js/app/q-add-content.js', 'js/notif-panel.js']
identity = {'kind': 'theme-gateway-notification-noemoji', 'parent': parent,
            'builder': sha((root / 'scripts/build-direct.py').read_bytes()),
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
channel.update(epoch=112, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 112, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
