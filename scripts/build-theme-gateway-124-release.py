#!/usr/bin/env python3
"""Build an immutable epoch 124 on top of epoch 123 (owner panel site-design surface on the gateway, Dec 26).

The owner said the site-design screen inside the owner panel paints colours that break the design, and asked for it to
be fixed so a result shows. Its chrome was painting itself with the old --t-* palette (cream in light, solid black in
dark). Gateway section 29 adds --sdp-* tokens (dark translucent glass in dark, light translucent glass in light, thin
border, white text) and the panel CSS now reads them; the design preview keeps --t-* because it must show the chosen
colours. Section 29 also makes --bt-glass-card derive from the saved card colour with the gateway keeping alpha and
blur, so saving from the panel changes the site without being able to produce an opaque or cream block.
Rollback: epoch 123 (af930ef), 122 (2488a3b), 121 (8d0b6e3).
"""

























from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 123, 'parent must be epoch 123'
patches = ['theme/bliss-theme.css', 'css/site-design.css']
identity = {'kind': 'owner-site-design-panel-glass', 'parent': parent,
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
channel.update(epoch=124, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 124, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
