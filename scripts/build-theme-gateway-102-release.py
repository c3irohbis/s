#!/usr/bin/env python3
"""Build an immutable epoch 102 on top of epoch 101 (profile quick cards take the gateway glass, Dec 26).

The three cards under the name on the profile (تعيين صورة / تعديل بيانات / إعدادات) were solid
opaque blocks: rgb(20,20,22) with no visible border in dark, cream in light, icons in gold.
They now take the gateway's own glass surface: --bt-glass-card, --bt-sat + --bt-blur-soft,
--bt-r-card and --bt-shadow-card, with a hairline --bt-gold-140 border as the one subtle touch
that lifts the three cards off the page while staying inside the gateway palette. Icons are
cream (--bt-cream, new token) in dark and keep the owner's gold ink in light, where cream on a
cream card would disappear. No element removed or hidden.
Rollback: epoch 101 (c38bfe7), 100 (116f1f6), 99 (597283a).
"""




from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 101, 'parent must be epoch 101'
patches = ['theme/bliss-theme.css']
identity = {'kind': 'theme-gateway-profile-quick-cards', 'parent': parent,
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
channel.update(epoch=102, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 102, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
