#!/usr/bin/env python3
"""Build an immutable epoch 113 on top of epoch 112 (the banner a student actually sees, Dec 26).

Verified from a plain student account (s2, role User): the panel is on the logout glass with no emoji,
but the floating banner a student really gets is not that banner at all. The local banners built by
sections/news/lectures/exams-notifications.js painted themselves with an inline style (cream
var(--bg-card,#fff8e8) + gold border) outside the gateway, and printed the notification's stored title
verbatim, so the emoji saved in the database before epoch 112 still showed. Those four banners now take
a gateway class on the same notification glass tokens and strip emoji from title and body at render.
The root notification-permission.js permission dialog also loses its bell emoji.
Rollback: epoch 112 (dcde6de), 111 (aed826b), 110 (bdd9d0c).
"""















from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 112, 'parent must be epoch 112'
patches = ['theme/bliss-theme.css', 'js/sections-notifications.js', 'js/news-notifications.js', 'js/lectures-notifications.js', 'js/exams-notifications.js', 'notification-permission.js']
identity = {'kind': 'theme-gateway-local-banner-glass', 'parent': parent,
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
channel.update(epoch=113, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 113, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
