#!/usr/bin/env python3
"""Build an immutable epoch 61 on top of epoch 60 (read reductions, Dec 25).

Two read reductions, no rule change, no data change, no new index:

1. Quick notifications (js/quick-notifications.js): the hidden-state check was a
   getDoc per notification, paid even when the state document did not exist, and
   repeated on every snapshot change because the duplicate guard sat after the
   read. Hidden ids are now cached per user on the device (localStorage
   qnHidden:<uid>), the unknown ids of a snapshot are asked in one getDocs with
   where(documentId(),"in",ids) in batches of 30, and any id already checked in
   the session is skipped before any read. The rule already allows a signed-in
   user to read their own users/{uid}/quickNotificationStates (it has no
   resource-based condition), so a collection query passes unchanged.

2. Lost & found search (lost-found/js/lost-found-feed.js): the first search read
   every published post with no limit and repeated whenever the section redrew.
   Search now filters only the posts already loaded (zero extra reads), an
   "ابحث في الأقدم" button pages through the same loadNext/startAfter cursor so
   no post is read twice, loadSearch and _searchDocs are gone, and the search
   term comes from the visible search box instead of a module variable that
   survived a redraw."""
from pathlib import Path
import hashlib, json, subprocess, re

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
channel = json.loads((root / 'release-channel.json').read_text())
parent = channel['generation']
assert channel['epoch'] == 60, 'parent must be epoch 60'
patches = [
    'js/quick-notifications.js',
    'lost-found/js/lost-found-feed.js',
    'tests/lf-feed-pages.test.cjs',
    'tests/quick-notifications-reads.test.cjs',
    'tests/quick-notifications-emulator.test.cjs',
]
identity = {'kind': 'read-reductions-notifications-search', 'parent': parent,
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
channel.update(epoch=61, generation=generation, manifest=f'manifests/{generation}.json',
               manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    s = re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s)
    p.write_text(s)
subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'epoch': 61, 'parent': parent, 'generation': generation,
                  'patches': patches, 'resources': len(manifest['resources'])}))
