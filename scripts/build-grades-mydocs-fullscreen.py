#!/usr/bin/env python3
"""Build an immutable release: درجاتي and مستنداتي open full screen like attendance."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='af99260d603c2962d7b1bf102262fd039c9ea7ce5525b98e6d846fb7fb48fc96'
patches=['theme/bliss-theme.css','js/auth-ui.js','js/site-design.js','index.html','scripts/build-direct.py']
identity={'kind':'grades-mydocs-fullscreen','parent':parent,'patches':{p:sha((root/p).read_bytes())for p in patches}}
generation=sha(json.dumps(identity,sort_keys=True).encode())
dest=root/'release'/generation
expected={p.relative_to(root/'release'/parent):p.read_bytes()for p in (root/'release'/parent).rglob('*')if p.is_file()}
expected.update({Path(p):(root/p).read_bytes()for p in patches})
if dest.exists():
 actual={p.relative_to(dest):p.read_bytes()for p in dest.rglob('*')if p.is_file()}
 if actual!=expected:raise RuntimeError('Existing immutable generation failed integrity check')
else:
 dest.mkdir(parents=True)
 for p,data in expected.items():
  q=dest/p;q.parent.mkdir(parents=True,exist_ok=True);q.write_bytes(data)
# صفحات الإيبوك الجديد: نشيل كارت «خلفيات الموقع» وسطر تحميل js/site-backgrounds.js
_dest_html=dest/'index.html'
_dead=dest/'js'/'site-backgrounds.js'
if _dead.exists(): _dead.unlink()
if _dest_html.exists():
 _h=_dest_html.read_text()
 _a=_h.find('<!-- ══ قسم: خلفيات الموقع ══ -->'); _b=_h.find('<!-- ══ قسم: تصميم موقع ══ -->')
 if _a!=-1 and _b!=-1 and _a<_b: _h=_h[:_a]+_h[_b:]
 _h=_h.replace('<script src="js/site-backgrounds.js?v=1" type="module"></script>\n','')
 _dest_html.write_text(_h)
# بصمة نسخة لصور الخلفية: نفس المسار + هاش الملف، فالصورة الجديدة بتظهر فورًا بعد أي بناء
import hashlib as _hl
_css=dest/'theme'/'bliss-theme.css'
if _css.exists():
 _c=_css.read_text()
 for _name in ('dark','light'):
  _f=root/'backgrounds'/f'{_name}.webp'
  if _f.exists():
   _v=_hl.sha256(_f.read_bytes()).hexdigest()[:10]
   _c=_c.replace(f'/s/backgrounds/{_name}.webp', f'/s/backgrounds/{_name}.webp?v={_v}')
 _css.write_text(_c)
manifest=json.loads((root/'manifests'/f'{parent}.json').read_text())
manifest['resources']=[r for r in manifest['resources'] if r['requestKey'].split('?')[0] not in ('js/site-backgrounds.js',)]
manifest.update(generation=generation,derivedInput=identity)
for r in manifest['resources']:
 r['backing']=r['backing'].replace('/'+parent+'/', '/'+generation+'/')
 p=root/r['backing'];r.update(size=p.stat().st_size,sha256=sha(p.read_bytes()))
raw=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode();(root/'manifests'/f'{generation}.json').write_bytes(raw)
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=170,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'patches':patches,'resources':len(manifest['resources'])}))
