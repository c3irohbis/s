#!/usr/bin/env python3
"""Build an immutable epoch 184 on top of epoch 183 (theme work, commit 85716f2).

Omar's rule: signing up with an address that already has a confirmed account is refused
before any verification link is sent, with «عندك حساب بالإيميل دا بالفعل» — for email and
Google alike. The Worker does the lookup inside the request and answers 409 exists; the
client shows the owner's line instead of a sent state, and Google sign-up refuses an email
that already has an account. Only the two client files are patched here; everything else,
including backgrounds/dark.webp and backgrounds/light.webp, comes from the parent epoch.
Rollback: epoch 183 (85716f2, fabbaf36).
"""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 202, 'parent must be epoch 202'
assert parent == 'ccdb8bb3e3955cdb0bf936fde23ed0a6f307a90f65eddfc026d8a9ed35c7faa5', parent
patches = ['js/notif-permission.js']
identity = {'kind': 'notifications-postgres-feed', 'parent': parent,
            'patches': {p: sha((root / p).read_bytes()) for p in patches}}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation
expected = {p.relative_to(root / 'release' / parent): p.read_bytes()
            for p in (root / 'release' / parent).rglob('*') if p.is_file()}
expected.update({Path(p): (root / p).read_bytes() for p in patches})
# الملفين الميتين بيتشالوا من اللقطة الجديدة (مش بيتحملوا في أي مكان).
for dead in [Path('js/my-docs.js'), Path('js/mascot-splash-adapter.js')]:
    expected.pop(dead, None)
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
manifest['resources']=[r for r in manifest['resources'] if not r['backing'].endswith('/js/my-docs.js') and not r['backing'].endswith('/js/mascot-splash-adapter.js')]
manifest.update(generation=generation, derivedInput=identity)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=203, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 203, 'parent': parent, 'generation': generation, 'patches': patches,
                  'resources': len(manifest['resources'])}))
