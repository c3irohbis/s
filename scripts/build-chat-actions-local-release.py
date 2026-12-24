#!/usr/bin/env python3
"""Build an immutable epoch on top of the chat-local-update release (Omar's review, Dec 25).

Patch set:
  1. No server-read fallback on any message action. toggleReaction, castPollVote and
     adminDeleteMsg read the message from the device only; when the message is not on
     the device the action stops instead of paying a getDoc. getDoc leaves poll.js and
     n-admin-ban-unban.js entirely.
  2. The offline release list gains the two modules the chat path imports but the
     manifest never listed: js/chat-cache.js (imported by chat-listener.js since the
     public-chat cache shipped) and js/chat-local-update.js (imported by poll.js).
     Without them the service worker throws on a cold offline start and the chat
     module graph cannot load."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='7e880903be43b660ec8fe8109bc8b146dbde6d8e1ab78ca5b903566267b008bd'
patches=['js/poll.js','js/app/n-admin-ban-unban.js']
# الموديولات اللي مسار الشات بيستوردها وما كانتش في المانيفست
add_resources=['js/chat-cache.js','js/chat-local-update.js']
identity={'kind':'chat-actions-local-only-and-offline-modules','parent':parent,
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
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=57,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'patches':patches,'added':add_resources,'resources':len(manifest['resources'])}))
