#!/usr/bin/env python3
"""Build an immutable epoch 121 on top of epoch 120 (light-fix palette into the gateway, Dec 26).

css/theme-light-fix.css still wrote 15 accent colours as hex literals (90 uses). They now read
--bt-hex-* tokens in the gateway, with the five colours that were not there yet added in section 26.
Every token value is identical to the literal it replaced (checked pairwise: 24 tokens used, 0
mismatches), so the light theme renders exactly as before; nothing but the source of the value changed.
Rollback: epoch 120 (87f4741), 119 (571fe13), 118 (80a3610).
"""























from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 120, 'parent must be epoch 120'
patches = ['theme/bliss-theme.css', 'css/theme-light-fix.css']
identity = {'kind': 'light-fix-hex-to-tokens', 'parent': parent,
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
channel.update(epoch=121, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 121, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
