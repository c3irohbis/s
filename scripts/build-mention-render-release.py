#!/usr/bin/env python3
"""Build an immutable release that adds js/mention-render.js (blue tappable @mentions) to the previous generation."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='efe355a4ef868042fc224cb89a39e7f8b4fbd8860ab5aeb0c39aaec1564cc0e5'
NEW='js/mention-render.js'
ANCHOR='<script type="module" src="js/mention.js?v=scoped-3"></script>'
TAG='<script src="js/mention-render.js?v=1" defer></script>'
pindex=(root/'release'/parent/'index.html').read_text(encoding='utf-8')
assert pindex.count(ANCHOR)==1 and 'mention-render' not in pindex
index_new=pindex.replace(ANCHOR,ANCHOR+'\n'+TAG).encode()
identity={'kind':'mention-render','parent':parent,'files':{NEW:sha((root/NEW).read_bytes())},'index_sha256':sha(index_new)}
generation=sha(json.dumps(identity,sort_keys=True).encode())
dest=root/'release'/generation
expected={p.relative_to(root/'release'/parent):p.read_bytes()for p in (root/'release'/parent).rglob('*')if p.is_file()}
expected[Path('index.html')]=index_new
expected[Path(NEW)]=(root/NEW).read_bytes()
if dest.exists():
 actual={p.relative_to(dest):p.read_bytes()for p in dest.rglob('*')if p.is_file()}
 if actual!=expected:raise RuntimeError('Existing immutable generation failed integrity check')
else:
 dest.mkdir(parents=True)
 for p,data in expected.items():
  q=dest/p;q.parent.mkdir(parents=True,exist_ok=True);q.write_bytes(data)
manifest=json.loads((root/'manifests'/f'{parent}.json').read_text())
manifest.update(generation=generation,derivedInput=identity)
tmpl=next(r for r in manifest['resources'] if r['requestKey']=='js/mention.js?v=scoped-3')
manifest['resources'].append({**tmpl,'backing':'release/'+parent+'/'+NEW,'requestKey':'js/mention-render.js?v=1'})
for r in manifest['resources']:
 r['backing']=r['backing'].replace('/'+parent+'/', '/'+generation+'/')
 p=root/r['backing'];r.update(size=p.stat().st_size,sha256=sha(p.read_bytes()))
raw=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode();(root/'manifests'/f'{generation}.json').write_bytes(raw)
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=40,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'resources':len(manifest['resources'])}))
