#!/usr/bin/env python3
"""إيبوك 110: ألوان التصميم المكتوبة جوه ملفات الجافاسكريبت بتتنقل للبوابة.

بنلمس الألوان اللي جوّه CSS/HTML متولّد جوه الكود (ستايلات ونصوص HTML).
ما بنلمسش:
  - قيم المقارنة (=== / !==) وقيم الحساب (DEFAULT_HEX وحدود التباين) لأنها منطق مش تصميم.
  - ألوان خلفية الشات وتدرّج الفقاعات (استثناء المالك).
"""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
COLOUR = re.compile(r'#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*[.0-9]+\s*)?\)')
NAME = {'fff':'white','ffffff':'white','000':'black','000000':'black','060d1a':'ink-deep','fb923c':'orange-l',
        'ffc94d':'yellow','8d8d94':'grey-2','f2f2f4':'ink-2','111111':'near-black','c9a96e':'gold'}
SKIP_LINE = re.compile(r'===|!==|DEFAULT_HEX|const PURPLE|const BLUE|brightness|stored')
FILES = ['js/dm-extras.js', 'js/members-list.js', 'js/bubble-color.js', 'js/other-bubble-color.js']

def name_for(lit):
    if lit.startswith('#'):
        h = lit[1:].lower()
        if len(h) == 3: h = ''.join(c*2 for c in h)
        return '--bt-' + NAME.get(h, 'hex-' + h)
    n = [float(x) for x in re.findall(r'\d*\.?\d+', lit)]
    return '--bt-x-%d-%d-%d-%d' % (n[0], n[1], n[2], round((n[3] if len(n) > 3 else 1) * 1000))

tokens = {}
report = {}
for rel in FILES:
    p = root / rel
    src = p.read_text()
    out_lines = []
    counter = [0]
    for line in src.split('\n'):
        if SKIP_LINE.search(line):
            out_lines.append(line)
            continue
        def repl(m):
            lit = m.group(0)
            tok = name_for(lit)
            tokens[tok] = lit
            counter[0] += 1
            return 'var(%s)' % tok
        new = COLOUR.sub(repl, line)
        out_lines.append(new)
    p.write_text('\n'.join(out_lines))
    left = len([l for l in p.read_text().split('\n') if COLOUR.search(l) and not SKIP_LINE.search(l)])
    report[rel] = [counter[0], left]

gwtext = gw.read_text()
defined = set(re.findall(r'(--bt-[a-z0-9_-]+)\s*:', gwtext))
new = {k: v for k, v in tokens.items() if k not in defined}
if new:
    block = ['', '/* ──────────────────────────────────────────────',
             '   23) ألوان التصميم المكتوبة جوه الجافاسكريبت',
             '   الستايلات والـHTML اللي بيتولّدوا جوه الكود بقوا بيشاوروا على توكنز البوابة.',
             '   ────────────────────────────────────────────── */', ':root{']
    block += ['  %s:%s;' % (k, v) for k, v in sorted(new.items())]
    block.append('}')
    gw.write_text(gwtext.rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print(json.dumps({'files': report, 'new_tokens': len(new), 'moved': sum(v[0] for v in report.values())}, ensure_ascii=False, indent=1))
