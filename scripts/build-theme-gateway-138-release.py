#!/usr/bin/env python3
"""Build an immutable epoch 138 on top of epoch 137 (card height + chat-row blur, Dec 27).

Two changes only:
1. Section 36: drop content-visibility:auto / contain-intrinsic-size from the chat rows. It is the reason the rows show no
   blur on Android Chrome: containment isolates the row from the page backdrop, so backdrop-filter has nothing to blur.
   The rows keep the exact same glass token, radius, margins, hairline edge and highlight.
2. Section 38: home cards get inner padding 18px -> 12px and the icon gap 8px -> 4px, so the card goes from 129px to
   113px. Measured first: the card is 129px in epoch 133 and 129px in 137, so the height never changed in this work; the
   hairline edge plus the photo made the whole card area visible and it reads larger. Nothing else touched.
Rollback: epoch 137 (df068cc), 136 (adb5c8d), 135 (7a6cf49)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 137, 'parent must be epoch 137'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'cards-shorter-and-row-blur', 'parent': parent,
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
channel.update(epoch=138, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 138, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
