#!/usr/bin/env python3
"""إيبوك 109: ألوان الستايلات المضمّنة في index.html بتتنقل للبوابة."""
from pathlib import Path
import json, re

root = Path(__file__).resolve().parent.parent
gw = root / 'theme/bliss-theme.css'
html_path = root / 'index.html'
COLOUR = re.compile(r'#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(?:,\s*[.0-9]+\s*)?\)')
NAME = {'fca5a5':'red-soft','f87171':'red','ef4444':'red-strong','22c55e':'green','4ade80':'green-l',
        '86efac':'green-soft','a78bfa':'violet','8b5cf6':'violet-2','f59e0b':'amber','3b82f6':'blue',
        '22d3ee':'cyan','14b8a6':'teal','c9a96e':'gold','b08a3e':'gold-deep','242426':'graphite',
        'd0daea':'steel','fff':'white','ffffff':'white'}

def name_for(lit):
    if lit.startswith('#'):
        h = lit[1:].lower()
        if len(h) == 3: h = ''.join(c*2 for c in h)
        return NAME.get(h, 'hex-' + h)
    n = [float(x) for x in re.findall(r'\d*\.?\d+', lit)]
    return 'x-%d-%d-%d-%d' % (n[0], n[1], n[2], round((n[3] if len(n) > 3 else 1) * 1000))

accents, statics = {}, {}

def fix_style(attr):
    def repl(m):
        val = m.group(1)
        lit = COLOUR.search(val).group(0)
        tok = '--bt-accent-' + name_for(lit)
        accents[tok] = lit
        return 'color:var(%s)' % tok
    attr = re.sub(r'\bcolor\s*:\s*([^;"]*?(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))[^;"]*)', repl, attr)

    def repl2(m):
        prop, val = m.group(1), m.group(2)
        lit = COLOUR.search(val).group(0)
        tok = '--bt-' + name_for(lit)
        statics[tok] = lit
        return '%s:%s' % (prop, val.replace(lit, 'var(%s)' % tok))
    attr = re.sub(r'\b([a-z-]+)\s*:\s*([^;"]*?(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))[^;"]*)', repl2, attr)
    return attr

src = html_path.read_text()
out = re.sub(r'style="([^"]*)"', lambda m: 'style="%s"' % fix_style(m.group(1)), src)
html_path.write_text(out)
left = [s for s in re.findall(r'style="([^"]*)"', out) if COLOUR.search(s)]
print(json.dumps({'accents': len(accents), 'statics': len(statics),
                  'inline_left_with_colour': len(left), 'sample_left': left[:2]}, ensure_ascii=False))

gwtext = gw.read_text()
defined = set(re.findall(r'(--bt-[a-z0-9_-]+)\s*:', gwtext))
new_acc = {k: v for k, v in accents.items() if k not in defined}
new_st = {k: v for k, v in statics.items() if k not in defined}
block = ['', '/* ──────────────────────────────────────────────',
         '   22) ألوان الستايلات المضمّنة في index.html',
         '   color المضمّن: في الغامق القيمة الأصلية، وفي الفاتح var(--text) —',
         '   نفس سلوك قواعد [style^="color:#..."] القديمة بالحرف.',
         '   أي لون في خاصية تانية: توكن ثابت بنفس القيمة.',
         '   ────────────────────────────────────────────── */', ':root{']
block += ['  %s:%s;' % (k, v) for k, v in sorted(new_st.items())]
block += ['  %s:%s;' % (k, v) for k, v in sorted(new_acc.items())]
block.append('}')
block.append('html.theme-light{')
block += ['  %s:var(--text);' % k for k in sorted(accents)]
block.append('}')
gw.write_text(gwtext.rstrip('\n') + '\n' + '\n'.join(block) + '\n')
print('new tokens:', len(new_acc), 'accents,', len(new_st), 'statics')
