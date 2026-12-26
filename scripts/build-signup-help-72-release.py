#!/usr/bin/env python3
"""Build an immutable epoch 72 on top of epoch 71 (all three step images fit the card at phone width, Dec 26).

Omar saw only two of his three screenshots in the card: the third image sat
below the fold of the inner scroll area. The three step images are re-cropped as
wide strips and capped in height so all three steps are visible without
scrolling at phone width. Same folder, no index.html change, no data, no reads.
Rollback: epoch 71 (ec17d1e), epoch 70 (ac1c41b), epoch 69 (3e78459)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 71, 'parent must be epoch 71'
patches = [
    'signup-help/signup-help.js',
    'signup-help/signup-help.css',
    'signup-help/img/step-1.jpg',
    'signup-help/img/step-2.jpg',
    'signup-help/img/step-3.jpg',
    'tests/signup-help.test.cjs',
]
identity = {'kind': 'signup-verification-help-card-fit', 'parent': parent,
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
channel.update(epoch=72, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 72, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
