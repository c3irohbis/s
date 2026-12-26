#!/usr/bin/env python3
"""إيبوك 103: كل قيم الضبابية (blur) في كل ملفات الستايل بتتنقل للبوابة.

blur(4px) بتتحوّل blur(var(--bt-blur-4)) بنفس القيمة بالحرف.
ما بنلمسش بلور جوه تعليق أو جوه url(...) أو جوه نص بين علامات تنصيص.
"""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
BLUR = re.compile(r'blur\(\s*(\d+(?:\.\d+)?)px\s*\)')

def mask(s):
    out = list(s)
    for m in re.finditer(r'/\*.*?\*/|url\([^)]*\)|"[^"]*"|\'[^\']*\'', s, flags=re.S):
        for i in range(m.start(), m.end()):
            if out[i] != '\n':
                out[i] = ' '
    return ''.join(out)

targets = [p for p in root.rglob('*.css')
           if p != gw and 'release/' not in str(p) and '.git' not in str(p)]
values = {}
report = {}
for p in sorted(targets):
    src = p.read_text()
    masked = mask(src)
    hits = list(BLUR.finditer(masked))
    if not hits:
        continue
    out = src
    for m in reversed(hits):
        v = float(m.group(1))
        tok = '--bt-blur-' + (str(int(v)) if v == int(v) else str(v).replace('.', '-'))
        values[tok] = m.group(1) + 'px'
        out = out[:m.start()] + 'blur(var(%s))' % tok + out[m.end():]
    p.write_text(out)
    report[str(p.relative_to(root))] = [len(hits), len(BLUR.findall(mask(p.read_text())))]

defined = set(re.findall(r'(--bt-[a-z0-9_-]+)\s*:', gw.read_text()))
new = {k: v for k, v in values.items() if k not in defined}
if new:
    block = ['', '/* ──────────────────────────────────────────────',
             '   18) قيم الضبابية (blur)',
             '   كل blur(Npx) كان مكتوب في أي ملف ستايل بقى blur(var(--bt-blur-N)) بنفس القيمة.',
             '   ────────────────────────────────────────────── */', ':root{']
    block += ['  %s:%s;' % (k, new[k]) for k in sorted(new)]
    block.append('}')
    gw.write_text(gw.read_text().rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print(json.dumps({'files': len(report), 'values_moved': sum(v[0] for v in report.values()),
                  'left': sum(v[1] for v in report.values()), 'new_tokens': len(new),
                  'token_values': new}, ensure_ascii=False, indent=1))
