#!/usr/bin/env python3
"""Build an immutable epoch 76 on top of epoch 75 (the signup card loses the green box, Dec 26).

Omar asked for the green confirmation text («أرسلنا رابط التأكيد…») to go, to
save space, and for the gold «⚠️ لم يصلني رابط التحقق» link to sit in its place.
auth-ui.js no longer prints that message; it marks the signup stage on #mailBox
(data-stage="sent"), and signup-help.js shows its link from that stage instead
of from the alert text. The link keeps the same position in the markup (right
after #mailAlert, under the password field, above the create-account button).
No design change beyond removing the box. Rollback: epoch 75 (aca8130),
74 (575374f), 73 (bef4b53), 72 (be543fd), 71 (ec17d1e)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 75, 'parent must be epoch 75'
patches = [
    'js/auth-ui.js',
    'signup-help/signup-help.js',
    'tests/signup-help.test.cjs',
]
identity = {'kind': 'signup-help-link-replaces-green-box', 'parent': parent,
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
channel.update(epoch=76, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 76, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
