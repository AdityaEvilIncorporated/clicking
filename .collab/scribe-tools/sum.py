import json,sys,statistics as st
R=[json.loads(l) for l in open(sys.argv[1])]
for w in ['two_unchecked','two','one']:
  r=[x for x in R if x.get('way')==w]
  if not r: continue
  S=[x['s'] for x in r]; tp=sum(s['tp'] for s in S);fp=sum(s['fp'] for s in S);fn=sum(s['fn'] for s in S);pr=sum(s['predictedRows'] for s in S)
  k={}
  for s in S:
    for d in s['doseIssues']: k[d['kind']]=k.get(d['kind'],0)+1
  ms=[x['ms'] for x in r if x.get('ms')]
  print(w,'n',len(r),'F1 %.1f'%(200*tp/max(1,2*tp+fp+fn)),'tp fp fn',tp,fp,fn,'| flagged rows',sum(s['hallucinatedRows'] for s in S),'/',pr,k,'| nulls',sum(s['correctNulls'] for s in S),'/',sum(s['expectedNulls'] for s in S),'| invalid',sum(not s['schemaValid'] for s in S),'| med ms',st.median(ms) if ms else '', 'max',max(ms) if ms else '')
if len(sys.argv)>2:
  for x in R:
    if x.get('way') in sys.argv[2].split(','):
      s=x['s']
      if s['doseIssues'] or s['fp'] or s['fn'] or x.get('err'): print(x['id'],x['way'],[(d['brand'],d['field'],d['kind']) for d in s['doseIssues']],'MISS',s['missedBrands'],'EXTRA',s['extraBrands'],x.get('err','')[:80]); print('   GOT ',x.get('rows')); print('   GOLD',x.get('gold')); print('   REV',x.get('review'))
