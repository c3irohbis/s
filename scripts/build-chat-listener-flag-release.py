#!/usr/bin/env python3
"""Build an immutable epoch on top of epoch 57 (reviewer round 1, Dec 25).

Patch set: window._chatOwnsMessageUpdates is removed from chat-listener.js. Its only
reader was _ensurePollListener, deleted in epoch 57, so the flag was dead state that
could still be left true by a failed init. Nothing reads it now and nothing sets it."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='d9d62dac6f77e330ea8354ad692443a95cb87b671780362f3af381929b07aee3'
patches=['js/chat-listener.js']
# الموديولات اللي مسار الشات بيستوردها وما كانتش في المانيفست
add_resources=[]
identity={'kind':'chat-listener-dead-flag-removed','parent':parent,
          'patches':{p:sha((root/p).read_bytes())for p in patches},
          'addedResources':{p:sha((root/p).read_bytes())for p in add_resources}}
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
manifest=json.loads((root/'manifests'/f'{parent}.json').read_text())
manifest.update(generation=generation,derivedInput=identity)
for r in manifest['resources']:
 r['backing']=r['backing'].replace('/'+parent+'/', '/'+generation+'/')
 p=root/r['backing'];r.update(size=p.stat().st_size,sha256=sha(p.read_bytes()))
present={r['requestKey'] for r in manifest['resources']}
for key in add_resources:
 if key in present:continue
 p=root/'release'/generation/key
 assert p.is_file(),'missing module in the new generation: '+key
 manifest['resources'].append({
  'backing':f'release/{generation}/{key}','contentType':'text/javascript',
  'headers':{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'},
  'requestKey':key,'required':True,'role':'asset',
  'sha256':sha(p.read_bytes()),'size':p.stat().st_size})
raw=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode();(root/'manifests'/f'{generation}.json').write_bytes(raw)
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=58,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'patches':patches,'added':add_resources,'resources':len(manifest['resources'])}))
