#!/usr/bin/env python3
"""Build an immutable epoch 100 on top of epoch 99 (feature stylesheets into the gateway, Dec 26).

The four stylesheets that live in feature folders instead of css/ were never swept:
grades/grades.css (242 colour values), lost-found/css/lost-found.css (164),
signup-help/signup-help.css (50) and ai/ai-assistant.css (25), plus the orphan
gateway-shell.css (11 colours + its font stack). All 481 colour values and the font
moved into gateway sections 15 and 16 as tokens with the identical values, and each
file now references tokens only: 0 colour literals left in any of the five. Verified
pairwise that every token's value equals the literal it replaced (481/481 identical).
Rollback: epoch 99 (597283a), 98 (1f42eaa), 97 (00cffa6).
"""


from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 99, 'parent must be epoch 99'
patches = ['theme/bliss-theme.css', 'grades/grades.css', 'lost-found/css/lost-found.css',
           'signup-help/signup-help.css', 'ai/ai-assistant.css', 'gateway-shell.css']
identity = {'kind': 'theme-gateway-feature-css', 'parent': parent,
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
channel.update(epoch=100, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 100, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
