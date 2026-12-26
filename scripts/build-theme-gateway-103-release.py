#!/usr/bin/env python3
"""Build an immutable epoch 103 on top of epoch 102 (every blur value into the gateway, Dec 26).

211 blur(Npx) literals across 22 stylesheets became blur(var(--bt-blur-N)) with 20 new tokens
holding the identical pixel values, so no rendering changes: 0 blur literals are left outside
theme/bliss-theme.css. This closes the blur half of the gateway rule.
Rollback: epoch 102 (33a45cc), 101 (c38bfe7), 100 (116f1f6).
"""





from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 102, 'parent must be epoch 102'
patches = ['theme/bliss-theme.css', 'ai/ai-assistant.css', 'css/account-archive.css', 'css/admin-redesign.css', 'css/apk-prompt.css', 'css/appearance-page.css', 'css/attendance.css', 'css/auth-ui.css', 'css/disclaimer-consent.css', 'css/instructions.css', 'css/military.css', 'css/my-docs.css', 'css/qr-share.css', 'css/quick-notifications.css', 'css/sheetaty.css', 'css/site-design.css', 'css/study-schedule.css', 'css/style.css', 'css/tuition-fees.css', 'css/update-notice.css', 'grades/grades.css', 'lost-found/css/lost-found.css', 'signup-help/signup-help.css', 'theme/bliss-theme.css']
identity = {'kind': 'theme-gateway-blur-tokens', 'parent': parent,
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
channel.update(epoch=103, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 103, 'parent': parent, 'generation': generation,
                  'resources': len(manifest['resources'])}))
