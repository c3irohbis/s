#!/usr/bin/env python3
"""Build an immutable chat-local-update release from the last shipped immutable source.

Patch set: the per-message history listeners are gone (Omar's adopted plan, Dec 25).
A private chat now attaches exactly one listener (the last-forty head); the public
chat keeps its device cache plus the tail listener. Every user action on a message
(reaction, poll vote, edit, delete) updates the message from the device instead of
a per-document listener, and also reads the message from the device instead of the
server, so the action costs zero extra reads. Old messages no longer update live:
another party's edit and read receipts on messages older than forty appear when the
conversation is opened again."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='1e454473436b8f1d4d0a57f7c5fb66ddbd6c83b843260d133579e87c3585a56b'
patches=['js/chat-listener.js','js/poll.js','js/chat-core.js','js/app/n-admin-ban-unban.js','js/chat-local-update.js']
identity={'kind':'chat-local-update-no-old-listeners','parent':parent,'patches':{p:sha((root/p).read_bytes())for p in patches}}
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
raw=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode();(root/'manifests'/f'{generation}.json').write_bytes(raw)
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=56,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
print(json.dumps({'generation':generation,'patches':patches,'resources':len(manifest['resources'])}))
