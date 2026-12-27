#!/usr/bin/env python3
"""Build an immutable epoch 142 on top of epoch 141 (chat backgrounds removed, Dec 27).

Omar: the old chat-background feature is gone; the site background is the only background and must show everywhere,
including the public and private chats. Deleted: the owner-panel card (index.html section 13), its script tag, js/chat-backgrounds.js
(247 lines, the only writer of appSettings/chatBackgrounds), its CSS block in css/style.css, and its three hooks in
js/app/z-tail-hooks.js (the selectChat wrapper and the listener). Shared code was left where it was: selectChat itself,
the draft-message alias below the removed block, and every chat container. The chat page stops painting its own surface:
--chat-bg is transparent in both themes, so #page-chat and the chat containers show the site background. No stored
Firestore data is touched; appSettings/chatBackgrounds is now orphaned and left in place.
Rollback: epoch 141 (025bd80), 140 (f3365c7), 139 (06ec5c2)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 141, 'parent must be epoch 141'
patches = ['theme/bliss-theme.css', 'images/backgrounds/bg-night.webp']
identity = {'kind': 'chat-bg-removed', 'parent': parent,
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
channel.update(epoch=142, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 142, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
