#!/usr/bin/env python3
"""Build an immutable epoch 70 on top of epoch 69 (signup: "لم يصلني رابط التحقق" help card, Dec 26).

Omar's ask: under the green box on the sign-up screen that says the confirmation
link was sent, a tappable line «لم يصلني رابط التحقق ⚠️». Tapping it opens an
in-page frosted-glass card (iOS-style sheet) with three numbered steps showing
his own Gmail screenshots: how to find the mail in Spam and press
«إكمال إنشاء الحساب». Tapping outside the card closes it.

Everything lives in its own folder `signup-help/` (css + js + img); index.html
only gains a <link> and a <script>. No data, no rules, no Firestore reads.
Rollback: epoch 69 (3e78459); epoch 68 (3011c4b) also kept."""
from pathlib import Path
import hashlib, json, re, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 69, 'parent must be epoch 69'
patches = [
    'signup-help/signup-help.js',
    'signup-help/signup-help.css',
    'signup-help/img/step-1.jpg',
    'signup-help/img/step-2.jpg',
    'signup-help/img/step-3.jpg',
    'tests/signup-help.test.cjs',
]
NEW_ASSETS = [
    ('signup-help/signup-help.js', 'text/javascript'),
    ('signup-help/signup-help.css', 'text/css'),
    ('signup-help/img/step-1.jpg', 'image/jpeg'),
    ('signup-help/img/step-2.jpg', 'image/jpeg'),
    ('signup-help/img/step-3.jpg', 'image/jpeg'),
]


def edit_index(t):
    css = '<link rel="stylesheet" href="css/auth-ui.css">'
    assert t.count(css) == 1, 'auth-ui.css link'
    t = t.replace(css, css + '\n<link rel="stylesheet" href="signup-help/signup-help.css">')
    body = '</body>'
    assert t.count(body) == 1, 'body close'
    t = t.replace(body, '<script defer src="signup-help/signup-help.js"></script>\n</body>')
    return t


identity = {'kind': 'signup-verification-help-card', 'parent': parent,
            'patches': {p: sha((root / p).read_bytes()) for p in patches},
            'index': 'signup-help-tags-v1'}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation
expected = {p.relative_to(root / 'release' / parent): p.read_bytes()
            for p in (root / 'release' / parent).rglob('*') if p.is_file()}
expected.update({Path(p): (root / p).read_bytes() for p in patches})
expected[Path('index.html')] = edit_index(expected[Path('index.html')].decode()).encode()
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
tmpl = next(r for r in manifest['resources'] if r['requestKey'] == 'images/app-icon.png')
for key, ctype in NEW_ASSETS:
    manifest['resources'].append(dict(tmpl, requestKey=key, contentType=ctype,
                                      backing='release/' + parent + '/' + key))
manifest.update(generation=generation, derivedInput=identity)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)
channel.update(epoch=70, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 70, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
