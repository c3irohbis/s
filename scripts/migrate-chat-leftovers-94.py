#!/usr/bin/env python3
"""إكمال المرحلة 2: الباقي من قيم الدردشات/الـDM خارج البوابة (إيبوك 94).

1) أي لون لسه مكتوب في أسطر الدردشات جوه css/style.css بيتحوّل لتوكن في البوابة.
2) قواعد الوضع الفاتح الخاصة بالدردشات في css/theme-light-fix.css بتتنقل بقواعدها
   كاملة للبوابة، والملف يتشال منها.
كل القيم بتفضل زي ما هي بالحرف، فمفيش تغيير بصري.
"""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
COLOUR = re.compile(r'rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[.0-9]+\s*\)|#[0-9a-fA-F]{3,8}\b')
CHAT = re.compile(r'\.(chat|dm|dms|bubble|call|status|member)[-a-zA-Z0-9_]*')
HEX_NAMES = {'fff':'white','ffffff':'white','000':'black','060d1a':'ink-deep','fca5a5':'danger-soft','8b5cf6':'violet','a78bfa':'violet-l','3b82f6':'blue','818cf8':'indigo','6577f6':'indigo-2','4a90e2':'blue-2','29b6f6':'sky','9fc3f0':'sky-soft','1a1a1a':'graphite','0d1117':'graphite-deep','0d1f3c':'navy-deep','3ecf6e':'online','5a5a5e':'grey','caa79a':'blush','a9756a':'blush-deep','ff5a5f':'red'}
RGB_NAMES = {(255,255,255):'w',(0,0,0):'k',(201,169,110):'gold',(224,178,60):'gold-2',(239,68,68):'danger',(180,20,20):'danger-deep',(28,28,30):'card-solid',(20,20,22):'bg-solid',(13,31,60):'navy',(130,165,205):'steel',(120,155,200):'steel-2',(160,195,235):'steel-3',(167,139,250):'violet-a',(176,138,62):'bronze'}

def token_for(lit):
    if lit.startswith('#'):
        h = lit[1:].lower()
        return '--bt-' + HEX_NAMES.get(h, 'hex-' + h)
    n = [float(x) for x in re.findall(r'[0-9.]+', lit)]
    fam = RGB_NAMES.get((int(n[0]), int(n[1]), int(n[2])), 'x-%d-%d-%d' % (int(n[0]), int(n[1]), int(n[2])))
    return '--bt-%s-%d' % (fam, round(n[3] * 1000))

def safe_replace(line, tokens):
    # ما بنلمسش أي لون جوه url(...) أو جوه نص بين علامات تنصيص
    spans = [(m.start(), m.end()) for m in re.finditer(r'url\([^)]*\)|"[^"]*"|\'[^\']*\'', line)]
    def inside(i):
        return any(a <= i < b for a, b in spans)
    out, last = [], 0
    for m in COLOUR.finditer(line):
        if inside(m.start()):
            continue
        tok = token_for(m.group(0))
        tokens.setdefault(tok, m.group(0))
        out.append(line[last:m.start()])
        out.append('var(%s)' % tok)
        last = m.end()
    out.append(line[last:])
    return ''.join(out)

tokens, changed = {}, []
p = root / 'css/style.css'
lines = p.read_text().splitlines(True)
new = []
for line in lines:
    if CHAT.search(line) and COLOUR.search(line):
        r = safe_replace(line, tokens)
        if r != line:
            changed.append(line.strip()[:70])
        new.append(r)
    else:
        new.append(line)
p.write_text(''.join(new))

# نقل قواعد الوضع الفاتح الخاصة بالدردشات من theme-light-fix.css للبوابة
lf = root / 'css/theme-light-fix.css'
src = lf.read_text()
rules, i, keep, moved = [], 0, [], []
# تقسيم بسيط: كل قاعدة من أول selector لحد القوس المقفول
pattern = re.compile(r'([^{}]+)\{([^{}]*)\}')
pos = 0
for m in pattern.finditer(src):
    keep.append(src[pos:m.start()])
    sel, body = m.group(1), m.group(2)
    if CHAT.search(sel) or CHAT.search(body):
        moved.append(m.group(0).strip())
    else:
        keep.append(m.group(0))
    pos = m.end()
keep.append(src[pos:])
lf.write_text(''.join(keep).rstrip('\n') + '\n')

block = ['', '/* ──────────────────────────────────────────────',
         '   9) المرحلة 2 — تكملة: أوفررايد الوضع الفاتح للدردشات',
         '   القواعد دي كانت في css/theme-light-fix.css واتنقلت هنا بقيمها.',
         '   ────────────────────────────────────────────── */']
block += moved
if tokens:
    block += ['', '/* توكنز إضافية ظهرت في أسطر الدردشات جوه css/style.css */', ':root{']
    for name in sorted(tokens):
        if ('  %s:' % name) not in gw.read_text():
            block.append('  %s:%s;' % (name, tokens[name]))
    block.append('}')
gw.write_text(gw.read_text().rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print(json.dumps({'style_lines_changed': len(changed), 'new_tokens': len(tokens),
                  'light_rules_moved': len(moved)}, ensure_ascii=False))
