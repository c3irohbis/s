#!/usr/bin/env python3
"""Build an immutable release that removes the rooms feature (code only; no data, rules or index changes)."""
from pathlib import Path
import hashlib,json,subprocess,re
root=Path(__file__).resolve().parent.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
parent='72305158e540b6336732a0fb508efe2a0bf35fb611b646f8824a82deab820bc9'
patches=['css/dms-page.css', 'css/style.css', 'css/theme-light-fix.css', 'js/app-main.js', 'js/app/f-nav-chatpage.js', 'js/app/l-requests-chat-helpers-ban.js', 'js/app/m-chat-send-ui.js', 'js/app/y-reply-fwd.js', 'js/app/z-tail-hooks.js', 'js/calls.js', 'js/chat-backgrounds.js', 'js/chat-core.js', 'js/chat-listener.js', 'js/chat-presence-text.js', 'js/chat-reply.js', 'js/chat-select.js', 'js/chat-send.js', 'js/dm-extras.js', 'js/dms-page.js', 'js/mascot-notifs.js', 'js/mention-render.js', 'js/pin-message.js', 'js/report.js', 'lang/egyptian.js', 'lang/english.js', 'js/app/u-session-stop.js']
deleted=['js/app/u-rooms.js']
def edit_index(t):
 a=t.index('<!-- ══ قسم 8: الغرف ══ -->');b=t.index('<!-- ══ قسم 9: الأخبار ══ -->')
 t=t[:a]+t[b:]
 for old,new in [('<button class="chat-bg-tab" data-bgtype="rooms" onclick="selectBgTab(this)">الغرف</button>\n',''),('رفع وإدارة خلفيات الشات العام والغرف والخاص','رفع وإدارة خلفيات الشات العام والخاص')]:
  assert t.count(old)==1,old
  t=t.replace(old,new)
 return t
identity={'kind':'rooms-removal','parent':parent,'patches':{p:sha((root/p).read_bytes())for p in patches},'deleted':deleted,'index':'rooms-blocks-removed-v1'}
generation=sha(json.dumps(identity,sort_keys=True).encode())
dest=root/'release'/generation
expected={p.relative_to(root/'release'/parent):p.read_bytes()for p in (root/'release'/parent).rglob('*')if p.is_file()}
for d in deleted:del expected[Path(d)]
expected.update({Path(p):(root/p).read_bytes()for p in patches})
expected[Path('index.html')]=edit_index(expected[Path('index.html')].decode()).encode()
if dest.exists():
 actual={p.relative_to(dest):p.read_bytes()for p in dest.rglob('*')if p.is_file()}
 if actual!=expected:raise RuntimeError('Existing immutable generation failed integrity check')
else:
 dest.mkdir(parents=True)
 for p,data in expected.items():
  q=dest/p;q.parent.mkdir(parents=True,exist_ok=True);q.write_bytes(data)
manifest=json.loads((root/'manifests'/f'{parent}.json').read_text())
tmpl=next(r for r in manifest['resources'] if r['requestKey']=='js/app/u-rooms.js')
manifest['resources']=[r for r in manifest['resources'] if r['requestKey'] not in deleted]
manifest['resources'].append(dict(tmpl,requestKey='js/app/u-session-stop.js',backing='release/'+parent+'/js/app/u-session-stop.js'))
manifest.update(generation=generation,derivedInput=identity)
for r in manifest['resources']:
 r['backing']=r['backing'].replace('/'+parent+'/', '/'+generation+'/')
 p=root/r['backing'];r.update(size=p.stat().st_size,sha256=sha(p.read_bytes()))
raw=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode();(root/'manifests'/f'{generation}.json').write_bytes(raw)
channel=json.loads((root/'release-channel.json').read_text());channel.update(epoch=49,generation=generation,manifest=f'manifests/{generation}.json',manifestSHA256=sha(raw),rollback=False);(root/'release-channel.json').write_text(json.dumps(channel,indent=2)+'\n')
for name in ['forum-feed.js','notification-permission.js']:
 p=root/name;s=p.read_text();s=re.sub(r'/s/release/[a-f0-9]{64}/', '/s/release/'+generation+'/',s);p.write_text(s)
subprocess.run(['python3',str(root/'scripts/build-direct.py')],check=True,cwd=root)
assert not any('dnbvvfita' in p.read_text(errors='ignore')for p in dest.rglob('*.js'))
print(json.dumps({'generation':generation,'resources':len(manifest['resources'])}))
