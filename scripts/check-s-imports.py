#!/usr/bin/env python3
"""Fail the build if any file served from /s/ uses a RELATIVE ES import.

Incident 215: notification-permission.js (served at /s/notification-permission.js)
imported "./firestore-safe.js", which resolves to /s/firestore-safe.js (404) and broke
the whole app module graph for ~3.5 minutes. Files published at /s/ must import with an
absolute /s/release/<generation>/... path (the epoch build rewrites the generation).
"""
import re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# ملفات بتتحمّل من /s/ مباشرة (مش من داخل release/<gen>/)
S_FILES = ['notification-permission.js', 'forum-feed.js', 'lazy-sections.js',
           'library-feed.js', 'notify-fanout.js', 'direct-entry-bridge.js']
PAT = re.compile(r'''(?:^|\n)\s*(?:import|export)\s[^;\n]*?from\s*['"](\.{1,2}/[^'"]+)['"]''')

def strip_comments(text):
    # نشيل البلوكات والتعليقات السطرية قبل الفحص (أمثلة الاستخدام في التعليقات مش imports حقيقية)
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    return '\n'.join(re.sub(r'//.*$', '', ln) for ln in text.splitlines())

bad = []
for name in S_FILES:
    p = ROOT / name
    if not p.exists():
        continue
    for i, line in enumerate(strip_comments(p.read_text(encoding='utf-8')).splitlines(), 1):
        m = PAT.search('\n' + line)
        if m:
            bad.append(f'{name}:{i}: relative import "{m.group(1)}"')
if bad:
    print('FAIL: files served from /s/ must use absolute /s/release/<gen>/ imports:')
    for b in bad:
        print('  ' + b)
    sys.exit(1)
print('ok: no relative imports in /s/ files')
