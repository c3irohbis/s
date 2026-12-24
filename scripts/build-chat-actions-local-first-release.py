#!/usr/bin/env python3
"""Build an immutable epoch on top of epoch 59 (offline queue fix, Dec 25).

The per-message queue must never wait for the server acknowledgement: a Firestore
write promise stays pending while offline, so awaiting it inside the queue made an
undo hang until the network came back. The queue now serializes only the local
decision and apply; the write is sent without being awaited, and a rejected write
rolls its own change back only if nothing later touched those fields.

Patch set: actions on the same message are serialized per message, so two quick taps
cannot both compute from the same stale local copy (the second tap read before the
first write applied, which left Firestore and the device disagreeing, and a second
poll vote could leave the user in two options). The reaction write now removes the
user from every emoji they actually have, the same set the local function clears, so
the two can never differ. The local delete patch carries deletedByRole like the
write does."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='bf05e916a4653dc49fa271bbe602251048bdad36139fad3a9a10c3218724cc06'
patches=['js/chat-local-update.js','js/poll.js']
# الموديولات اللي مسار الشات بيستوردها وما كانتش في المانيفست
add_resources=[]
identity={'kind':'chat-actions-local-first','parent':parent,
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
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=60,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'patches':patches,'added':add_resources,'resources':len(manifest['resources'])}))
