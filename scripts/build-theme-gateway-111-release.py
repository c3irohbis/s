#!/usr/bin/env python3
"""Build an immutable epoch 111 on top of epoch 110 (notifications: logout-button glass, no emoji, Dec 26).

The owner pointed at the logout button and asked for the notification surface to look exactly like it,
very transparent white glass, with no emoji at all. Both now read the same gateway tokens
(--bt-glass-btn / --bt-glass-btn-border, white .06 + white .18 border in dark, black .06 + black .15
in light, exactly the logout button's values) with blur(--bt-blur-24), so the two stay identical if
either changes. Emoji are gone from the notification panel's icon map, its stored items, the
notification permission card title and the 16 icon squares in the notification settings rows;
empty icon slots are hidden. No colour literals added.
Rollback: epoch 110 (bdd9d0c), 109 (8642ef3), 108 (7151fac).
"""













from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 110, 'parent must be epoch 110'
patches = ['theme/bliss-theme.css', 'js/notif-panel.js', 'js/notif-permission.js', 'index.html']
identity = {'kind': 'theme-gateway-notification-glass', 'parent': parent,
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
channel.update(epoch=111, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 111, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
