#!/usr/bin/env python3
"""Build an immutable epoch on top of the current release: measurement ledger (BUDG item 1).

No behaviour change: in-memory counters only.
  • worker/metrics.js — per-isolate counters (requests by route/status, Supabase calls/rows,
    KV reads/writes, edge cache hit/miss/304/put). Memory only, no storage, no secrets.
  • worker/bliss-gateway.js — wires those counters; /v1/health returns the numbers only to a
    verified owner token, anonymous health is unchanged.
  • js/firestore-safe.js — extends the existing __blissReadAudit with Firestore counters
    (getDoc/getDocs/count/listeners/snapshots/docsRead/writes). Wrappers keep the same
    arguments and the same return values.
  • js/data-metrics.js — client counters for gateway requests and Supabase Realtime
    (connections/subscriptions/messages/closes) plus a measurement section in the owner page.
Tests: tests/data-metrics.test.cjs.

The Worker itself is deployed separately (wrangler), not by this epoch.
"""
from pathlib import Path
import hashlib, json, subprocess

root = Path(__file__).resolve().parent.parent
sha = lambda b: hashlib.sha256(b).hexdigest()
parent = '6ed56c01745530cc37c676ee13bd94341dd87c0ecb8a9e5399d96ef6d9cd32b7'  # generation of epoch 184
patches = ['js/firestore-safe.js']
add_resources = ['js/data-metrics.js']

identity = {'kind': 'data-ledger', 'parent': parent,
            'patches': {p: sha((root / p).read_bytes()) for p in patches},
            'addedResources': {p: sha((root / p).read_bytes()) for p in add_resources}}
generation = sha(json.dumps(identity, sort_keys=True).encode())
dest = root / 'release' / generation

expected = {p.relative_to(root / 'release' / parent): p.read_bytes()
            for p in (root / 'release' / parent).rglob('*') if p.is_file()}
expected.update({Path(p): (root / p).read_bytes() for p in patches})
expected.update({Path(p): (root / p).read_bytes() for p in add_resources})

if dest.exists():
    actual = {p.relative_to(dest): p.read_bytes() for p in dest.rglob('*') if p.is_file()}
    if actual != expected:
        raise RuntimeError('Existing immutable generation failed integrity check')
else:
    dest.mkdir(parents=True)
    for p, data in expected.items():
        q = dest / p; q.parent.mkdir(parents=True, exist_ok=True); q.write_bytes(data)

manifest = json.loads((root / 'manifests' / f'{parent}.json').read_text())
manifest.update(generation=generation, derivedInput=identity)
for r in manifest['resources']:
    r['backing'] = r['backing'].replace('/' + parent + '/', '/' + generation + '/')
    p = root / r['backing']
    r.update(size=p.stat().st_size, sha256=sha(p.read_bytes()))
present = {r['requestKey'] for r in manifest['resources']}
for key in add_resources:
    if key in present: continue
    p = root / 'release' / generation / key
    assert p.is_file(), 'missing module in the new generation: ' + key
    manifest['resources'].append({
        'backing': f'release/{generation}/{key}', 'contentType': 'text/javascript',
        'headers': {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'},
        'requestKey': key, 'required': True, 'role': 'asset',
        'sha256': sha(p.read_bytes()), 'size': p.stat().st_size})

raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
(root / 'manifests' / f'{generation}.json').write_bytes(raw)

channel = json.loads((root / 'release-channel.json').read_text())
channel.update(epoch=185, generation=generation,
               manifest=f'manifests/{generation}.json', manifestSHA256=sha(raw), rollback=False)
(root / 'release-channel.json').write_text(json.dumps(channel, indent=2) + '\n')

import re
for name in ['forum-feed.js', 'notification-permission.js']:
    p = root / name
    s = p.read_text()
    p.write_text(re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/' + generation + '/', s))

subprocess.run(['python3', str(root / 'scripts/build-direct.py')], check=True, cwd=root)
print(json.dumps({'generation': generation, 'epoch': channel['epoch'],
                  'patches': patches, 'added': add_resources,
                  'resources': len(manifest['resources'])}))
