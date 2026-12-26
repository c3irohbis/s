#!/usr/bin/env python3
"""إيبوك 100: كنس ملفات الستايل اللي في مجلدات الميزات (مش جوه css/) للبوابة.

grades/grades.css, lost-found/css/lost-found.css, signup-help/signup-help.css,
ai/ai-assistant.css, gateway-shell.css — كل لون مكتوب بيتحوّل لتوكن في البوابة
بنفس القيمة بالحرف. ما بنلمسش لون جوه تعليق أو جوه url(...) أو جوه نص بين علامات تنصيص.
"""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
COLOUR = re.compile(r'rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*[.0-9]+\s*)?\)|#[0-9a-fA-F]{3,8}\b')
TARGETS = ['grades/grades.css', 'lost-found/css/lost-found.css',
           'signup-help/signup-help.css', 'ai/ai-assistant.css']
HEX_NAMES = {'fff':'white','ffffff':'white','000':'black','060d1a':'ink-deep','fca5a5':'danger-soft',
             '8b5cf6':'violet','a78bfa':'violet-l','3b82f6':'blue','818cf8':'indigo','6577f6':'indigo-2',
             '4a90e2':'blue-2','29b6f6':'sky','9fc3f0':'sky-soft','1a1a1a':'graphite','0d1117':'graphite-deep',
             '0d1f3c':'navy-deep','3ecf6e':'online','5a5a5e':'grey','caa79a':'blush','a9756a':'blush-deep',
             'ff5a5f':'red','5eead4':'teal-soft','0d9488':'teal','2c2c2e':'card2','242426':'graphite-2'}
RGB_NAMES = {(255,255,255):'w',(0,0,0):'k',(201,169,110):'gold',(224,178,60):'gold-2',
             (239,68,68):'danger',(180,20,20):'danger-deep',(28,28,30):'card-solid',
             (20,20,22):'bg-solid',(13,31,60):'navy',(130,165,205):'steel',(120,155,200):'steel-2',
             (160,195,235):'steel-3',(167,139,250):'violet-a',(176,138,62):'bronze'}

def token_for(lit):
    if lit.startswith('#'):
        return '--bt-' + HEX_NAMES.get(lit[1:].lower(), 'hex-' + lit[1:].lower())
    n = [float(x) for x in re.findall(r'\d*\.?\d+', lit)]
    fam = RGB_NAMES.get((int(n[0]), int(n[1]), int(n[2])), 'x-%d-%d-%d' % (int(n[0]), int(n[1]), int(n[2])))
    if len(n) < 4:
        return '--bt-%s-1000' % fam
    return '--bt-%s-%d' % (fam, round(n[3] * 1000))

def mask(src):
    """نسخة بنفس الطول، بس التعليقات والـ url والنصوص بين علامات تنصيص بتبقى مسافات."""
    out = list(src)
    for m in re.finditer(r'/\*.*?\*/|url\([^)]*\)|"[^"]*"|\'[^\']*\'', src, flags=re.S):
        for i in range(m.start(), m.end()):
            if out[i] != '\n':
                out[i] = ' '
    return ''.join(out)

tokens = {}
report = {}
for rel in TARGETS:
    p = root / rel
    src = p.read_text()
    masked = mask(src)
    hits = list(COLOUR.finditer(masked))
    if not hits:
        report[rel] = [0, 0]
        continue
    out = src
    for m in reversed(hits):
        tok = token_for(m.group(0))
        tokens.setdefault(tok, m.group(0))
        out = out[:m.start()] + 'var(%s)' % tok + out[m.end():]
    p.write_text(out)
    report[rel] = [len(hits), len(COLOUR.findall(mask(p.read_text())))]

defined = set(re.findall(r'(--bt-[a-z0-9_-]+)\s*:', gw.read_text()))
new = {k: v for k, v in tokens.items() if k not in defined}
if new:
    block = ['', '/* ──────────────────────────────────────────────',
             '   15) كنس ملفات الميزات (grades / lost-found / signup-help / ai)',
             '   كل لون كان مكتوب في ملفات الميزات دي اتنقل هنا بنفس قيمته بالحرف.',
             '   ────────────────────────────────────────────── */', ':root{']
    block += ['  %s:%s;' % (k, new[k]) for k in sorted(new)]
    block.append('}')
    gw.write_text(gw.read_text().rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print(json.dumps({'files': report, 'new_tokens': len(new),
                  'values_moved': sum(v[0] for v in report.values())}, ensure_ascii=False, indent=1))
