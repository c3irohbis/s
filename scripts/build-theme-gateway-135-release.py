#!/usr/bin/env python3
"""Build an immutable epoch 135 on top of epoch 134 (photo crop for readable text, Dec 27).

Omar's direction: no colour at all in the glass. Section 35 puts every surface on pure backdrop blur over his own
night-peak photo: one shared filter token (blur 26px + saturate 100%), transparent fill, no border, no gloss, no
shadow, no scrim and no top fade, and the dark-mode text tokens (--muted, --av-sub, placeholders) raised to white so
every word stays readable without a tint. The photo moves onto html and body, dark mode only; the light theme keeps its
old background untouched. bg-night.webp ships inside the release tree so the url() resolves after deploy.

135: with the exact-fit photo the chat-list rows landed on the bright snow, so white text had no contrast left. The photo
is now viewport-fixed and zoomed to 150% at center 12%, which puts the rows on the dark sky while keeping the peak, and
the field placeholders go from 72% to 85% white. No colour is added.
Rollback: epoch 134 (094463f), 133 (3c95cd2), 132 (e789339)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 134, 'parent must be epoch 134'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'glass-zero-colour-crop', 'parent': parent,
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
channel.update(epoch=135, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 135, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
