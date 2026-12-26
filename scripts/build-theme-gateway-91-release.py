#!/usr/bin/env python3
"""Build an immutable epoch 91 on top of epoch 90 (theme gateway, phase 1, Dec 26).

Omar asked for one site-wide theme gateway: a single file that owns every design
value (colours, transparency, blur, glassmorphism, radii, shadows, fonts,
backgrounds) and feeds every part of the site. Phase 1 = the gateway file itself
plus the top bar, the bottom bar and the two home cards, and the dark-background
stripes settled inside the theme. Old docstring kept below for lineage.

Omar asked to try the glass surfaces in the dark theme with a white translucent
layer rgba(255,255,255,.12) instead of the black one, more blur and a thin white
edge. It is a trial: if it does not look right we go back to epoch 84. The light
theme keeps today values exactly through the --g-* tokens.
Rollback: epoch 85 (900823b), 84 (2e60588), 83 (6f50d07), 82 (2a004d2).
"""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 90, 'parent must be epoch 90'
patches = ['css/style.css', 'index.html', 'theme/bliss-theme.css']
identity = {'kind': 'theme-gateway-phase-1', 'parent': parent,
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
# الملف الجديد لازم يدخل قائمة الموارد عشان يبقى جزء من الريليز وبيتخزن أوفلاين
theme_entry = {'backing': f'release/{parent}/theme/bliss-theme.css', 'contentType': 'text/css',
               'headers': {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'},
               'required': True, 'role': 'asset'}
for key in ('theme/bliss-theme.css', 'theme/bliss-theme.css?v=1'):
    entry = dict(theme_entry, requestKey=key)
    if not any(r['requestKey'] == key for r in manifest['resources']):
        manifest['resources'].append(entry)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=91, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 91, 'parent': parent, 'generation': generation, 'patches': patches,
                  'resources': len(manifest['resources'])}))
