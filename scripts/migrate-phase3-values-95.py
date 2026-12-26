#!/usr/bin/env python3
"""المرحلة 3 (شريحة 1): نقل قيم التصميم للبروفايل واللوحات وكروت المنتدى والإعدادات (إيبوك 95).

بيحوّل كل لون مكتوب في ملفات المناطق دي لتوكن في البوابة بنفس القيمة بالحرف.
كمان بيمسك أسطر نفس المناطق جوه css/style.css.
"""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
COLOUR = re.compile(r'rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[.0-9]+\s*\)|#[0-9a-fA-F]{3,8}\b')
FILES = ['css/admin-redesign.css', 'css/site-design.css', 'css/appearance-page.css',
         'css/theme-toggle.css', 'css/forum-cards-colors.css', 'css/why-here-forum.css']
STYLE_SEL = re.compile(r'\.(profile|owner|admin|forum|settings|appearance|stat|count|panel|sheet|modal)[-a-zA-Z0-9_]*')
HEX_NAMES = {'fff':'white','ffffff':'white','000':'black','060d1a':'ink-deep','fca5a5':'danger-soft','8b5cf6':'violet','a78bfa':'violet-l','3b82f6':'blue','818cf8':'indigo','6577f6':'indigo-2','4a90e2':'blue-2','29b6f6':'sky','9fc3f0':'sky-soft','1a1a1a':'graphite','0d1117':'graphite-deep','0d1f3c':'navy-deep','3ecf6e':'online','5a5a5e':'grey','caa79a':'blush','a9756a':'blush-deep','ff5a5f':'red'}
RGB_NAMES = {(255,255,255):'w',(0,0,0):'k',(201,169,110):'gold',(224,178,60):'gold-2',(239,68,68):'danger',(180,20,20):'danger-deep',(28,28,30):'card-solid',(20,20,22):'bg-solid',(13,31,60):'navy',(130,165,205):'steel',(120,155,200):'steel-2',(160,195,235):'steel-3',(167,139,250):'violet-a',(176,138,62):'bronze'}

def token_for(lit):
    if lit.startswith('#'):
        h = lit[1:].lower()
        return '--bt-' + HEX_NAMES.get(h, 'hex-' + h)
    n = [float(x) for x in re.findall(r'[0-9.]+', lit)]
    fam = RGB_NAMES.get((int(n[0]), int(n[1]), int(n[2])), 'x-%d-%d-%d' % (int(n[0]), int(n[1]), int(n[2])))
    return '--bt-%s-%d' % (fam, round(n[3] * 1000))

tokens = {}
def safe_replace(line):
    spans = [(m.start(), m.end()) for m in re.finditer(r'url\([^)]*\)|"[^"]*"|\'[^\']*\'', line)]
    inside = lambda i: any(a <= i < b for a, b in spans)
    out, last = [], 0
    for m in COLOUR.finditer(line):
        if inside(m.start()):
            continue
        tok = token_for(m.group(0))
        tokens.setdefault(tok, m.group(0))
        out.append(line[last:m.start()]); out.append('var(%s)' % tok); last = m.end()
    out.append(line[last:])
    return ''.join(out)

report = {}
for f in FILES:
    p = root / f
    src = p.read_text()
    before = len(COLOUR.findall(src))
    p.write_text('\n'.join(safe_replace(l) for l in src.split('\n')))
    report[f] = [before, len(COLOUR.findall(p.read_text()))]

p = root / 'css/style.css'
lines = p.read_text().split('\n')
out = [safe_replace(l) if (STYLE_SEL.search(l) and COLOUR.search(l)) else l for l in lines]
p.write_text('\n'.join(out))
report['css/style.css (phase-3 selector lines)'] = [None, len([l for l in p.read_text().split('\n') if STYLE_SEL.search(l) and COLOUR.search(l)])]

defined = set(re.findall(r'(--bt-[a-z0-9_-]+)\s*:', gw.read_text()))
new = {k: v for k, v in tokens.items() if k not in defined}
if new:
    block = ['', '/* ──────────────────────────────────────────────',
             '   10) المرحلة 3 — قيم البروفايل واللوحات وكروت المنتدى والإعدادات',
             '   اتنقلت من ملفات المناطق دي بنفس قيمها بالحرف.',
             '   ────────────────────────────────────────────── */', ':root{']
    block += ['  %s:%s;' % (k, new[k]) for k in sorted(new)]
    block.append('}')
    gw.write_text(gw.read_text().rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print(json.dumps({'per_file': report, 'new_tokens': len(new), 'total_new_values': len(tokens)}, ensure_ascii=False, indent=1))
