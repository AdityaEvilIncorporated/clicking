import json,sys
a,b=int(sys.argv[1]),int(sys.argv[2])
C=[json.loads(l) for l in open('/tmp/w/notes-clean.jsonl')]
N={json.loads(l)['id']:json.loads(l) for l in open('/tmp/w/notes-noisy.jsonl')}
def s(x): return f"CC {[c['text'] for c in x['chief_complaints']]} DX {[d['text'] for d in x['diagnosis']]} INV {[i['name'] for i in x['investigations']]}\n   ADV {[i['text'] for i in x['advice']]} FU {x['follow_up'] and (x['follow_up']['after_days'],x['follow_up']['condition'])}"
for r in C[a:b]:
    g=json.load(open(f"/tmp/w/own/{r['id']}.json"))['expected']
    print('=====',r['id']); print('\n'.join(t['speaker'][0].upper()+': '+t['text'] for t in r['transcript']))
    print('SHEET ADV',[x['text'] for x in g['advice']],'FU',g['follow_up'] and (g['follow_up']['after_days'],g['follow_up']['condition']))
    print('CLEAN',s(r['rx'])); print('NOISY',s(N[r['id']]['rx']))
