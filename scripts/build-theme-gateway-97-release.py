#!/usr/bin/env python3
"""Build an immutable epoch 97 on top of epoch 96 (sweep the rest of the css files, Dec 26).

Phase 2 of the gateway: chats, calls, statuses and members. Every design value
(colour, transparency, font, blur) that was written inside their eight style
files moved into theme/bliss-theme.css as tokens with the exact same values, and
the files now reference the tokens only. No visual change is intended: this epoch
is about the gateway owning the values. Rollback: epoch 92 (a0b2a12), 91 (3acf3c3),
90 (3cb4897).
Epoch 91's build ran the entry builder more than once, so the built entry page
accumulated three <meta name="bis-release"> tags and three lazy-sections script
tags, and its first meta still carried epoch 90's generation. That made the
offline-preparation message carry a stale generation (silently skipped) and the
manual update check compare against the wrong generation. Nothing visual changes:
this epoch only makes the entry builder idempotent and regenerates a clean entry
page. Rollback: epoch 91 (3acf3c3), 90 (3cb4897), 89 (3a4a846).
"""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 96, 'parent must be epoch 96'
patches = ['theme/bliss-theme.css'] + ['css/' + n for n in ['account-archive.css', 'admin-redesign.css', 'apk-prompt.css', 'appearance-page.css', 'attendance.css', 'auth-ui.css', 'bubble-blur.css', 'bubble-color.css', 'chat-bubbles.css', 'chat-header.css', 'chat-list.css', 'chat-newdesign.css', 'chat-reply.css', 'disclaimer-consent.css', 'dms-page.css', 'expenses.css', 'forum-cards-colors.css', 'instructions.css', 'mascot-designer.css', 'mascot-dialog-adapter.css', 'mascot-login-adapter.css', 'mascot-toast-adapter.css', 'mascot-underdev-adapter.css', 'mascot.css', 'military.css', 'my-docs.css', 'panel-grid.css', 'qr-share.css', 'quick-notifications.css', 'sheetaty.css', 'site-design.css', 'splash.css', 'study-schedule.css', 'theme-toggle.css', 'tuition-fees.css', 'update-notice.css', 'why-here-forum.css']]
identity = {'kind': 'theme-gateway-sweep-css', 'parent': parent,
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
channel.update(epoch=97, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 97, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
