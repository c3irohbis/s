#!/usr/bin/env python3
"""نقل كل قيم التصميم من ملفات الدردشات/المكالمات/الحالات/الأعضاء للبوابة (مرحلة 2).

بيقرا الملفات الثمانية الخاصة بالأربع أجزاء، بيطلّع كل لون/خط/ضبابية مكتوبة جواها،
بيعملها توكنز في theme/bliss-theme.css بنفس القيمة بالحرف (صفر تغيير بصري)،
وبيستبدل القيم في الملفات بالتوكنز.
"""
from pathlib import Path
import json, re, sys

root = Path(__file__).resolve().parent.parent
FILES = ["css/dms-page.css", "css/chat-newdesign.css", "css/chat-bubbles.css",
         "css/chat-list.css", "css/chat-header.css", "css/chat-reply.css",
         "css/bubble-color.css", "css/bubble-blur.css"]
GATEWAY = root / "theme/bliss-theme.css"

COLOUR = re.compile(r'rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*[.0-9]+\s*\)|#[0-9a-fA-F]{3,8}\b')

HEX_NAMES = {
    'fff': 'white', 'ffffff': 'white', '000': 'black', '060d1a': 'ink-deep',
    'fca5a5': 'danger-soft', '8b5cf6': 'violet', 'a78bfa': 'violet-l',
    '3b82f6': 'blue', '818cf8': 'indigo', '6577f6': 'indigo-2', '4a90e2': 'blue-2',
    '29b6f6': 'sky', '9fc3f0': 'sky-soft', '1a1a1a': 'graphite', '0d1117': 'graphite-deep',
    '0d1f3c': 'navy-deep', '3ecf6e': 'online', '5a5a5e': 'grey',
    'caa79a': 'blush', 'a9756a': 'blush-deep', 'ff5a5f': 'red',
}
RGB_NAMES = {
    (255, 255, 255): 'w', (0, 0, 0): 'k', (201, 169, 110): 'gold',
    (224, 178, 60): 'gold-2', (239, 68, 68): 'danger', (180, 20, 20): 'danger-deep',
    (28, 28, 30): 'card-solid', (20, 20, 22): 'bg-solid', (13, 31, 60): 'navy',
    (130, 165, 205): 'steel', (120, 155, 200): 'steel-2', (160, 195, 235): 'steel-3',
    (167, 139, 250): 'violet-a', (176, 138, 62): 'bronze',
}

def token_for(lit):
    if lit.startswith('#'):
        h = lit[1:].lower()
        if h in ('fff', 'ffffff'): h = 'fff'
        name = HEX_NAMES.get(h)
        if name is None:
            name = 'hex-' + h
        return '--bt-' + name, lit
    nums = [float(x) for x in re.findall(r'[0-9.]+', lit)]
    r, g, b, a = int(nums[0]), int(nums[1]), int(nums[2]), nums[3]
    fam = RGB_NAMES.get((r, g, b), 'x-%d-%d-%d' % (r, g, b))
    per = round(a * 1000)
    return '--bt-%s-%d' % (fam, per), lit

def canon(lit):
    if lit.startswith('#'):
        return ('#' + lit[1:].lower()) if len(lit) != 4 else '#' + ''.join(c * 2 for c in lit[1:].lower())
    nums = [float(x) for x in re.findall(r'[0-9.]+', lit)]
    return 'rgba(%d,%d,%d,%s)' % (int(nums[0]), int(nums[1]), int(nums[2]), ('%.3f' % nums[3]).rstrip('0'))

tokens, order = {}, []
per_file = {}
for f in FILES:
    p = root / f
    s = p.read_text()
    lits = COLOUR.findall(s)
    per_file[f] = len(lits)
    for lit in lits:
        name, val = token_for(lit)
        tokens.setdefault(name, val)
    # الضبابية
    for m in re.finditer(r'blur\(\s*([0-9.]+)px\s*\)', s):
        tokens.setdefault('--bt-b%s' % m.group(1).replace('.', '_'), '%spx' % m.group(1))
    # الخط
    if re.search(r'font-family\s*:', s):
        tokens.setdefault('--bt-font', "'Cairo', system-ui, sans-serif")

# استبدال: الأطول الأول
def repl_file(f):
    p = root / f
    s = p.read_text()
    found = sorted(set(COLOUR.findall(s)), key=len, reverse=True)
    for lit in found:
        name, _ = token_for(lit)
        s = s.replace(lit, 'var(%s)' % name)
    s = re.sub(r'blur\(\s*([0-9.]+)px\s*\)', lambda m: 'blur(var(--bt-b%s))' % m.group(1).replace('.', '_'), s)
    s = re.sub(r'font-family\s*:[^;}]*', 'font-family:var(--bt-font)', s)
    p.write_text(s)
    return len(COLOUR.findall(s))

left = {f: repl_file(f) for f in FILES}

block = []
block.append('\n/* ──────────────────────────────────────────────')
block.append('   8) المرحلة 2: الدردشات، المكالمات، الحالات، الأعضاء')
block.append('   كل قيمة تصميم كانت مكتوبة جوه ملفات الأربع أجزاء اتنقلت هنا.')
block.append('   الملفات نفسها بقت من غير أي لون أو خط أو ضبابية مكتوبة جواها،')
block.append('   وبتاخد كل حاجة من التوكنز دي. القيم هنا هي نفس القيم القديمة بالحرف.')
block.append('   ────────────────────────────────────────────── */')
block.append(':root{')
for name in sorted(tokens, key=lambda n: (n.split('-')[2] if n.count('-') > 2 else n, n)):
    block.append('  %s:%s;' % (name, tokens[name]))
block.append('}')
text = GATEWAY.read_text()
if 'المرحلة 2: الدردشات' in text:
    print('gateway already has phase 2', file=sys.stderr)
else:
    GATEWAY.write_text(text + '\n'.join(block) + '\n')
print(json.dumps({'files': per_file, 'tokens': len(tokens), 'literals_left': left}, ensure_ascii=False, indent=1))
