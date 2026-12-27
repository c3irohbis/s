#!/usr/bin/env python3
"""Build an immutable epoch 136 on top of epoch 135 (chat rows on the exact card glass, Dec 27).

Omar asked why the chat cards are not on the same code as the home cards. They already were: same shared filter token
(blur 26px + saturate 100%), same 20px radius, no fill, no border, no shadow. What differed was the backdrop - the rows
sat on the smooth dark sky, so the blur had nothing to blur and each row read as flat text on the photo. Section 36 keeps
zero colour and instead (1) moves the viewport-fixed photo to 100% 30%, so the peak and its rock sit behind the rows and
the glass becomes visible the way it is on the home cards, (2) gives the rows, the search bar and the archived row the
card margins (12px sides, 10px gap) and radius, and (3) puts content-visibility on each row so one backdrop-filter per
row does not cost the phone its scroll (measured: 40 rows, worst frame 27ms -> 19ms with it).
Rollback: epoch 135 (7a6cf49), 134 (094463f), 133 (3c95cd2)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 135, 'parent must be epoch 135'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'glass-zero-colour-rows', 'parent': parent,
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
channel.update(epoch=136, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 136, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
