# Scores the notes of a run, field by field. python3 notes_score.py run.jsonl clipsdir [v]
import json,re,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).parent))
f,clips=sys.argv[1:3]; V=len(sys.argv)>3
from sheet40 import S
def parse(i):
    opt=i.startswith('?'); t,_,p=i.lstrip('?').partition('~'); return t,re.compile(p or re.escape(t),re.I),opt
def sheet(i): return S[i]
T={k:[0,0,0,0] for k in ['cc','dx','test','adv']}; fu=[0,0,0]; n=0; other=0; past_as_order=0
for l in open(f):
    r=json.loads(l); x=r.get('rx'); i=r['id']; s=sheet(i); n+=1
    if not x: print('NO DRAFT',i,r.get('err')); x=dict(chief_complaints=[],diagnosis=[],investigations=[],advice=[],follow_up=None)
    # an order can also stand in the advice, the follow-up or a medicine's instructions
    inst=' '.join(str(m.get('instructions') or '') for m in x.get('medications',[])); fc=str((x['follow_up'] or {}).get('condition') or '')
    field=dict(cc=[c['text'] for c in x['chief_complaints']],dx=[d['text'] for d in x['diagnosis']],test=[t['name'] for t in x['investigations']],adv=[a['text'] for a in x['advice']])
    extra=dict(cc='',dx='',test=' '.join(field['adv'])+' '+fc,adv=inst+' '+fc+' '+' '.join(field['test']))
    other+=any(re.search('[\u0600-\u0dff]',t) for v in field.values() for t in v)
    for k in T:
        gold=[parse(g) for g in s[k]]; notes=field[k]; text=' | '.join(notes)+' | '+extra[k]
        miss=[t for t,p,o in gold if not p.search(text) and not o]; hit=sum(1 for t,p,o in gold if p.search(text) and not o)
        extraN=[t for t in notes if not any(p.search(t) for _,p,_ in gold)]
        T[k][0]+=hit;T[k][1]+=len(miss);T[k][2]+=len(extraN);T[k][3]+=len(notes)
        if V and (miss or extraN): print(i,k,'MISSED',miss,'NOT ON SHEET',extraN)
    g=json.load(open(f'{clips}/{i}.json'))['expected']['follow_up']; a=x['follow_up'] and x['follow_up']['after_days']; b=g and g['after_days']
    fu[0 if a==b else 1 if a is None else 2]+=1
    if V and a!=b: print(i,'follow-up',a,'sheet',b)
names=dict(cc='complaints',dx='diagnosis',test='tests ordered',adv='advice')
for k,(h,m,e,t) in T.items(): print(f'{names[k]:14} found {h}/{h+m} = {100*h/max(1,h+m):.0f}%   not on sheet {e} of {t} written')
print(f'follow-up days right {fu[0]}, empty {fu[1]}, wrong {fu[2]} of {n};  other letters in {other}')
