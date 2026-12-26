#!/usr/bin/env python3
"""Build an immutable epoch 131 on top of epoch 130 (real glassmorphism, Dec 26).

The page background is a rich, calm mesh image (dark and light, ~8 KB and ~7 KB webp) and every large surface is real
glass: a translucent fill mixed from --t-card/--t-card2/--t-bg2 so the site-design keys still tint it, plus saturate +
blur, a thin light border and a top highlight. Section 33 owns the recipe; the solid breakers (item cards, news/user/
stat cards, every *-sheet, chat header, panel topbar, settings modal + sheet, search fields) now read the same tokens.
Chat-room backgrounds and the bubble gradient are untouched.
Rollback: epoch 130 (28ad847), 129 (c59245b), 128 (c00d549).
"""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 130, 'parent must be epoch 130'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-dark.webp', 'images/backgrounds/bg-light.webp']
identity = {'kind': 'real-glassmorphism', 'parent': parent,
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
channel.update(epoch=131, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 131, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
