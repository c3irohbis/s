#!/usr/bin/env python3
"""Build an immutable epoch 81 on top of epoch 77 (the lamp caption reads as lit by the lamp, Dec 26).

Omar said «دوس ع الأبجورة» under the lamp was too faint and asked for it to look
like the lamp's light is falling on it. It used to pulse its own opacity down to
.28 and sat in a cool blue-grey in the light theme. Now the words stay at full
opacity in a warm lit colour with a warm text glow, and a soft light pool behind
them breathes instead. Only css/auth-ui.css changes; no markup, no font, no
metrics, so nothing on the screen moves. Rollback: epoch 80 (21893a5), 79 (826f7d5), 78 (b0fb568), 77 (2187c50),
75 (aca8130), 74 (575374f), 73 (bef4b53)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 80, 'parent must be epoch 81'
patches = ['css/auth-ui.css']
identity = {'kind': 'login-door-and-figure-bigger', 'parent': parent,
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
channel.update(epoch=81, generation=generation, manifest=f'manifests/{generation}.json',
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
