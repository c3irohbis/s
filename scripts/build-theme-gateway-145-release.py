#!/usr/bin/env python3
"""Build an immutable epoch 145 on top of epoch 144 (light parity, mechanical pass, Dec 27).

Omar: light mode still misses surfaces. This time every visible element on the page was snapshotted in both themes and the
computed styles diffed: 24 differences on home, 22 of them real. Section 43 fixes them: the inner highlight goes back to the
dark value (white 10% instead of 55%), the bell button, the context menus and the profile/attendance/report cards lose their
white 92% fills and their drop shadows for the dark glass block, the three scrims become transparent with blur 18 like
.modal-backdrop in dark, close buttons and reaction buttons go transparent with a hairline, and the orange button is the same
orange in both themes. Dark is untouched: every rule is html.theme-light.
Rollback: epoch 144 (00b0138), 143 (92ffe7b), 142 (ee54278)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 144, 'parent must be epoch 144'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'light-parity-2', 'parent': parent,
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
channel.update(epoch=145, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 145, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
