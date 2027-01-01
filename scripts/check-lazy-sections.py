#!/usr/bin/env python3
"""Fail the build if a file the running site will request is missing from the release tree.

Silent gap this closes: js/my-docs.js was referenced by lazy-sections.js but absent from the
tree, so the card only showed "section unavailable" for users and no build complained.
Checks every lazy-loaded section js/css and every same-origin asset the entry page requests.
Usage: check-lazy-sections.py [generation]
"""
from pathlib import Path
import json, re, sys

root = Path(__file__).resolve().parent.parent
gen = sys.argv[1] if len(sys.argv) > 1 else json.loads((root / 'release-channel.json').read_text())['generation']
base = root / 'release' / gen
if not base.is_dir():
    sys.exit('check-lazy-sections: release tree missing: release/%s' % gen)

missing = []


def need(path, why):
    if not path.is_file():
        missing.append('%s  (%s)' % (path, why))


lazy = (root / 'lazy-sections.js').read_text()
for m in re.finditer(r"js:'([^'?]+)", lazy):
    need(base / 'js' / m.group(1), 'lazy-sections.js js:')
for m in re.finditer(r"css:\[([^\]]*)\]", lazy):
    for name in re.findall(r"'([^']+)'", m.group(1)):
        need(base / 'css' / name, 'lazy-sections.js css:')

html = (base / 'index.html').read_text()
for m in re.finditer(r'(?:src|href)="([^"{}]+)"', html):
    u = m.group(1).split('?')[0].split('#')[0]
    if not u or u.startswith(('http://', 'https://', '//', 'data:', 'mailto:')):
        continue
    if u.endswith('/'):
        continue  # directory reference (base href)
    if u.startswith('/s/release/'):
        path = root / 'release' / u[len('/s/release/'):]
    elif u.startswith('/s/'):
        continue  # repo-root files served by Pages (manifest.json, sw) are not in the release source
    elif u.startswith('/'):
        continue
    else:
        path = base / u
    need(path, 'index.html asset')

# المانيفست هو اللي بيحدد إيه اللي بيترفع فعلاً — ملف موجود في الشجرة ومش في المانيفست = مش هيوصل للموقع
manifest = json.loads((root / 'manifests' / (gen + '.json')).read_text())
keys = {r['requestKey'].split('?')[0] for r in manifest['resources']}
for m in re.finditer(r"js:'([^'?]+)", lazy):
    rel = 'js/' + m.group(1)
    if rel not in keys:
        missing.append(rel + '  (موجود في lazy-sections.js ومش في مانيفست ' + gen + ')')
for m in re.finditer(r"css:\[([^\]]*)\]", lazy):
    for name in re.findall(r"'([^']+)'", m.group(1)):
        rel = 'css/' + name
        if rel not in keys:
            missing.append(rel + '  (في lazy-sections.js ومش في المانيفست)')

if missing:
    print('check-lazy-sections: %d required file(s) missing from release/%s' % (len(missing), gen))
    for item in missing:
        print('  - ' + item)
    sys.exit(1)
print('check-lazy-sections: ok (%s)' % gen)
