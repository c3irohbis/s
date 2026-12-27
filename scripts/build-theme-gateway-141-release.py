#!/usr/bin/env python3
"""Build an immutable epoch 141 on top of epoch 140 (light mode = copy of dark, Dec 27).

Omar: light mode must be a 100% copy of the dark design; the only difference between the two modes is the background image.
Measured on 140, light differed on geometry and glass as well: home cards 18px padding / 129px tall / creamy fill / drop
shadow / blur 16 saturate 1.4, search bar and archive radius 14 with 20px side margins and blur 24 saturate 2, topbar,
bottom nav, modal and toast with creamy fills, drop shadows and blur 30/28/16, inputs with a white fill. Section 40 puts
every one of those surfaces back on the dark geometry, the same --bt-glass-filter token, the same 1px hairline and the same
inner highlight. Kept different on purpose: the hairline tint (black 10% instead of white 18%, because white is invisible
on a light background), the ink colour, and the background image. Dark mode is untouched: every rule is html.theme-light.
Rollback: epoch 140 (f3365c7), 139 (06ec5c2), 138 (50b6750)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 140, 'parent must be epoch 140'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'light-parity', 'parent': parent,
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
channel.update(epoch=141, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 141, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
