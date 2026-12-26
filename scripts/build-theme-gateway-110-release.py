#!/usr/bin/env python3
"""Build an immutable epoch 110 on top of epoch 109 (design colours inside JS into the gateway, Dec 26).

28 colour literals in the styles and HTML that js/dm-extras.js, js/bubble-color.js and
js/other-bubble-color.js generate became var(--bt-...) references, plus the three inline colours in
js/members-list.js (ink-deep, orange-l, white). 15 new tokens hold the identical values, every one
of them defined. Deliberately untouched: comparison values (=== / !==), the DEFAULT_HEX and
brightness maths (logic, not styling), and the chat background and bubble gradient colours, which
are the owner's stated exception. node --check passes on all four files.
Rollback: epoch 109 (8642ef3), 108 (7151fac), 107 (b178b69).
"""












from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 109, 'parent must be epoch 109'
patches = ['theme/bliss-theme.css', 'js/dm-extras.js', 'js/members-list.js',
           'js/bubble-color.js', 'js/other-bubble-color.js']
identity = {'kind': 'theme-gateway-js-colours', 'parent': parent,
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
channel.update(epoch=110, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 110, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
