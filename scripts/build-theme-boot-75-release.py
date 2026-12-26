#!/usr/bin/env python3
"""Build an immutable epoch 75 on top of epoch 74: apply the theme before the first paint.

Omar asked only for the flash fix, not for a switch on the login screen. The
theme used to be applied by js/settings-modal.js, which is a deferred module: the
page painted dark first and then switched to light on a light phone. A tiny
inline script in the head now reads the same keys (app_theme, _lightLocked,
prefers-color-scheme) and sets the class before any stylesheet or paint; the real
logic and the saving stay in settings-modal.js. No design change, no data reads.
Rollback: epoch 74 (575374f), 73 (bef4b53), 72 (be543fd), 71 (ec17d1e)."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 74, 'parent must be epoch 74'

BOOT = (
    '<script>/* الثيم قبل أول رسم: نفس مفاتيح js/settings-modal.js (app_theme ثم وضع النظام) */\n'
    'try{var t=localStorage.getItem("app_theme")||"auto";'
    'if(localStorage.getItem("_lightLocked")==="1")t="dark";'
    'var L=t==="light"||(t==="auto"&&window.matchMedia&&matchMedia("(prefers-color-scheme: light)").matches);'
    'if(L)document.documentElement.classList.add("theme-light");}catch(e){}</script>\n'
)

src = (root / 'release' / parent / 'index.html').read_text()
assert 'app_theme' not in src, 'parent already has a theme boot script'
marker = '<meta charset="UTF-8">'
assert marker in src
index_html = src.replace(marker, marker + '\n' + BOOT, 1).encode()

identity = {'kind': 'theme-boot-before-paint', 'parent': parent, 'index': sha(index_html)}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation
if dest.exists():
    if (dest / 'index.html').read_bytes() != index_html:
        raise RuntimeError('Existing immutable generation failed integrity check')
else:
    for p in (root / 'release' / parent).rglob('*'):
        if not p.is_file():
            continue
        q = dest / p.relative_to(root / 'release' / parent)
        q.parent.mkdir(parents=True, exist_ok=True)
        q.write_bytes(p.read_bytes())
    (dest / 'index.html').write_bytes(index_html)

manifest = json.loads((root / 'manifests' / f'{parent}.json').read_text())
manifest.update(generation=generation, derivedInput=identity)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=75, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 75, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
