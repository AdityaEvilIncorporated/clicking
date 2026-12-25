import json,sys
print_all=len(sys.argv)>2
for l in open(sys.argv[1]):
  x=json.loads(l)
  if x['err']: print(x['id'],x['err'][:90]); continue
  s=x['s']
  if not(s['doseIssues'] or s['fp'] or s['fn'] or print_all): continue
  print(x['id'],[(d['brand'],d['field'],d['kind']) for d in s['doseIssues']],'MISS',s['missedBrands'],'EXTRA',s['extraBrands'])
  for r in x.get('raw') or []: print('  RAW',r)
  for i,r in enumerate(x['rows']): print('  OUT',r[:4],x['review'][i]['removed'])
  for g in x['gold']: print('  GOLD',g)
