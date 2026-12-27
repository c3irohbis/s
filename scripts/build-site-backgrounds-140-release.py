#!/usr/bin/env python3
"""Build an immutable epoch 140 on top of epoch 139 (owner site-background card, Dec 27).

Omar: a new owner-panel section «خلفيات الموقع» that uploads one background per theme and applies it to the whole
site for everyone, so he stops asking us to change the image each time.

One data path only: the backgrounds live in the same document the owner design already uses
(appSettings/themeColors -> bgDark / bgLight), so every user gets them with the single design read of the open.
No new document, no new listener, no per-open read. bg-night.webp stays the dark fallback and bg-light.webp the light
fallback when a field is empty.

Files: index.html (card markup + script tag), js/site-design.js (carry the two fields, versioned write),
new js/site-backgrounds.js (apply + owner UI). Nothing touches the glass, the edge, card heights or the chat rows.
Rollback: epoch 139 (06ec5c2), 138 (50b6750), 137 (df068cc)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 139, 'parent must be epoch 139'
patches = ['index.html', 'js/site-design.js']
added = ['js/site-backgrounds.js']
identity = {'kind': 'owner-site-background-card', 'parent': parent,
            'builder': sha((root / 'scripts/build-direct.py').read_bytes()),
            'patches': {p: sha((root / p).read_bytes()) for p in patches},
            'added': {p: sha((root / p).read_bytes()) for p in added}}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation
expected = {p.relative_to(root / 'release' / parent): p.read_bytes()
            for p in (root / 'release' / parent).rglob('*') if p.is_file()}
expected.update({Path(p): (root / p).read_bytes() for p in patches})
expected.update({Path(p): (root / p).read_bytes() for p in added})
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
# الملف الجديد لازم يبقى في المانيفست بكلا مفتاحيه (بـ?v=1 وبدونه) عشان يتكاش أوفلاين زي باقي الملفات
_backing = f'release/{generation}/js/site-backgrounds.js'
for key in ['js/site-backgrounds.js', 'js/site-backgrounds.js?v=1']:
    p = root / _backing
    manifest['resources'].append({
        'backing': _backing, 'contentType': 'text/javascript',
        'headers': {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'},
        'requestKey': key, 'required': True, 'role': 'asset',
        'sha256': sha(p.read_bytes()), 'size': p.stat().st_size,
    })
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=140, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 140, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
