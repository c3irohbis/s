#!/usr/bin/env python3
"""Build an immutable epoch 83 on top of epoch 82 (burgundy door, Dec 26).

Omar sent a photo of a real front door and asked for the login button's door
in that colour, sized to sit inside the button. The door is now deep burgundy
with two tall recessed panels and a brass handle, the walking figure is back
beside it at rest, and both are 44px/41.25px (were 32px/30px). Button box, label
and colours of everything else are unchanged. This epoch makes the login
button's own state (fb--in) draw the same burgundy door instead of a hollow
outline, so the colour Omar asked for is the one he sees on the login screen. Rollback: epoch 82 (2a004d2), 81 (1832997),
80 (21893a5), 79 (826f7d5), 78 (b0fb568), 77 (2187c50), 76 (d307a71).
"""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 82, 'parent must be epoch 83'
patches = ['css/auth-ui.css', 'js/auth-ui.js']
identity = {'kind': 'login-door-burgundy-brass-in-state', 'parent': parent,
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
channel.update(epoch=83, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 80, 'parent': parent, 'generation': generation, 'patches': patches,
                  'resources': len(manifest['resources'])}))
