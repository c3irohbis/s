#!/usr/bin/env python3
"""Fail the build unless the published entry page and the service worker describe
the SAME approved release.

Checks (all read from the built tree, never from memory):
  1. <base href> of index.html is /s/release/<release-channel.generation>/
  2. <meta name="bis-release"> of index.html equals DIRECT_RELEASE.generation
  3. every resource URL in DIRECT_RELEASE that points into release/ points into
     release/<release-channel.generation>/ and nothing else
  4. every such resource still exists in the tree with the recorded size and sha256
  5. DIRECT_RELEASE.entry matches the built index.html (size + sha256)
"""
import hashlib, json, re, sys
from pathlib import Path

root = Path(__file__).resolve().parent.parent
fail = []
def bad(msg):
    fail.append(msg)
    print('FAIL: ' + msg)

channel = json.loads((root / 'release-channel.json').read_text())
gen = channel['generation']
html_bytes = (root / 'index.html').read_bytes()
html = html_bytes.decode('utf-8')

base = re.search(r'<base[^>]+href="([^"]+)"', html)
base = base.group(1) if base else ''
if base != '/s/release/%s/' % gen:
    bad('base href %r != /s/release/%s/' % (base, gen))

meta = re.search(r'<meta[^>]+name="bis-release"[^>]*content="([a-f0-9]{64})"', html) or \
       re.search(r'<meta[^>]+content="([a-f0-9]{64})"[^>]*name="bis-release"', html)
meta = meta.group(1) if meta else ''
if not meta:
    bad('index.html has no bis-release meta')

sw = (root / 'firebase-messaging-sw.js').read_text(encoding='utf-8')
i = sw.index('const DIRECT_RELEASE = ')
j = sw.index(';\n', i)
rel = json.loads(sw[i + len('const DIRECT_RELEASE = '):j])

if rel.get('schema') != 2:
    bad('map schema %r != 2' % rel.get('schema'))
if meta and rel.get('generation') != meta:
    bad('map generation %s != entry meta %s' % (str(rel.get('generation'))[:12], meta[:12]))

prefix = 'release/%s/' % gen
checked = 0
for r in rel.get('resources', []):
    u = r.get('url', '')
    if u.startswith('release/'):
        if not u.startswith(prefix):
            bad('resource points at another generation: %s' % u[:90])
            continue
        p = root / u.split('?')[0]
        if not p.exists():
            bad('resource missing from tree: %s' % u[:90])
            continue
        b = p.read_bytes()
        if len(b) != r.get('size'):
            bad('size mismatch %s (%d != %d)' % (u[:70], len(b), r.get('size')))
        if hashlib.sha256(b).hexdigest() != r.get('sha256'):
            bad('sha256 mismatch %s' % u[:70])
        checked += 1
    elif re.match(r'^[a-z0-9._-]+\.js\?v=[a-f0-9]{12}$', u):
        p = root / u.split('?')[0]
        if not p.exists():
            bad('root resource missing: %s' % u)
        else:
            b = p.read_bytes()
            if len(b) != r.get('size') or hashlib.sha256(b).hexdigest() != r.get('sha256'):
                bad('root resource mismatch: %s' % u)
    else:
        bad('resource URL outside the release or the root allowlist: %s' % u[:90])

e = rel.get('entry') or {}
if e.get('size') != len(html_bytes) or e.get('sha256') != hashlib.sha256(html_bytes).hexdigest():
    bad('map entry does not match the built index.html')

print('release-guard: channel %s | entry %s | map %s | %d release resources verified' %
      (gen[:12], (meta or '-')[:12], str(rel.get('generation'))[:12], checked))
if fail:
    print('release-guard: FAILED (%d)' % len(fail))
    sys.exit(1)
print('release-guard: OK')
