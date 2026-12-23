from pay import *
sub=lambda t,r='':f'<div style="display:flex;align-items:center;justify-content:space-between;min-height:34px"><h2 style="margin:0;font:600 17px/1.3 Mukta,sans-serif">{t}</h2>{r}</div>'
HD=lambda t,r='':f'<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:44px;margin-bottom:10px">{h1(t)}{r}</div>'
ck=lambda t:f'<label style="display:flex;gap:10px;align-items:center;font-size:16px;line-height:1.35;min-height:34px"><input type="checkbox" style="width:19px;height:19px;margin:0;flex:none;accent-color:{PEN}">{t}</label>'
G=f'border-top:1px solid {LINE};margin-top:14px;padding-top:10px'
C='min-width:0;box-sizing:border-box;padding:20px 28px 28px'
form=f'''<section aria-label="New token" style="flex:1 1 340px;min-width:0;display:flex;flex-direction:column;background:{WASH}"><div style="{C}">{HD('New token')}
<div style="display:flex;flex-direction:column;gap:11px">{inp('ph','Phone or name','98201 55501')}
<div style="display:flex;flex-wrap:wrap;gap:0 20px">{op('m.a','Ramesh')}{op('m.b','Sunita')}{op('m.c','Someone new')}</div>
<div style="display:flex;gap:20px">{inp('nm','Name','','flex:2','','name')}{inp('ag','Age, sex','','flex:1','','age')}</div>
<div style="display:flex;gap:20px">{inp('al','Allergies','','flex:1','placeholder="None known"')}<div style="flex:1;min-width:0">{sel('Doctor',['Dr. Sharma','Dr. Patel'],'width:100%','',True)}</div></div>
{si('noV',tx('Add vitals',at('onClick','vit'),'text-align:left'),'true')}{si('hasV','<div style="display:flex;gap:16px">'+''.join(inp('v'+str(i),l,'','flex:1') for i,l in enumerate(['BP','Temp','Pulse','Kg']))+'</div>')}</div></div>
<div style="{C};padding-top:16px;background:{BAND};flex:1"><div style="margin-bottom:10px">{sub('Payment',f'<label style="font-size:17px;display:flex;align-items:center;gap:4px;font-weight:600">₹<input aria-label="Fee" inputmode="numeric" value="{{{{ fee }}}}" onChange="{{{{ set.fee }}}}" style="{CTL};width:52px;text-align:right;font-weight:600"></label>')}
{payblock([('cash','Cash'),('upi','UPI'),('split','Split'),('later','Pay later')])}</div>
{ck('Send prescription on WhatsApp')}{ck('Patient agrees to recording')}
{btn('Give token {{ next }}','p','font-size:17px;width:100%;margin-top:10px',at('onClick','give'),48)}</div></section>'''
wait=f'''<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 18px;padding:14px 18px;margin-bottom:8px;background:{BAND}"><span style="{D};font-weight:700;font-size:44px;line-height:1;padding-top:8px;color:{PEN};min-width:92px">{si("odd","<span class=call style=display:inline-block>{{ now.t }}</span>","true")}{si("even","<span class=call style=display:inline-block>{{ now.t }}</span>")}</span><span style="font-size:16px;line-height:1.35;margin-right:auto"><strong style="font-weight:600;font-size:18px">{{{{ now.n }}}}</strong><br>With Dr. Sharma now</span>{b('Call next','p',at('onClick','call'))}</div>
<sc-for list="{{{{ queue }}}}" as="q" hint-placeholder-count="3"><div style="border-bottom:1px solid #ECEEF2;padding:12px 18px;animation:{{{{ q.an }}}}"><div style="display:flex;flex-wrap:wrap;align-items:center;gap:0 18px"><strong style="{D};font-weight:700;font-size:22px;width:54px;padding-top:4px">{{{{ q.t }}}}</strong><span style="flex:1 1 130px;font-size:16px;line-height:1.35"><strong style="font-weight:600;font-size:17px">{{{{ q.n }}}}</strong><br>{sm('{{ q.w }}')}</span><span style="flex:0 0 130px;font-size:16px;font-weight:{{{{ q.pw }}}};color:{{{{ q.pc }}}}">{{{{ q.p1 }}}}</span>{tx('{{ q.moreT }}',at('onClick','q.more'),'margin-left:auto;text-align:right')}</div>
<sc-if value="{{{{ q.open }}}}" hint-placeholder-val="{{{{ false }}}}"><div style="display:flex;gap:24px;padding-left:72px">{tx('Call now',at('onClick','q.call'))}{tx('Skip',at('onClick','q.skip'))}{tx('Cancel token',at('onClick','q.del'),'color:'+RED)}</div></sc-if></div></sc-for>{si('hasMore',f'<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 20px;padding:8px 18px;font-size:16px;color:{MUT}">{{{{ moreN }}}} more waiting, last is {{{{ lastT }}}}{tx("Show 20 more",at("onClick","showMore"))}</div>')}'''
ln=lambda h,t:f'<a href="{h}.dc.html" style="font-size:16px;font-weight:600;min-height:42px;display:flex;align-items:center;text-decoration:none">{t}</a>'
rw=lambda n,d,a:f'<div style="display:flex;flex-wrap:wrap;align-items:center;gap:0 24px;border-bottom:1px solid #ECEEF2;padding:12px 18px"><span style="flex:1 1 180px;line-height:1.35">{nm(n,d)}</span>{a}</div>'
P2=tx('Print')+tx('WhatsApp')
q=f'''<section aria-label="Queue" style="flex:3 1 560px;{C};display:flex;flex-direction:column"><div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 24px;margin-bottom:16px;min-height:44px"><div style="display:flex;flex-wrap:wrap;gap:0 28px">{op('t.wait','{{ n }} waiting')}{op('t.print','2 to print')}{op('t.fu','2 follow-ups')}</div>{sel('Show',['All doctors','Dr. Sharma','Dr. Patel'])}</div>
{si('t.wait.show',wait,'true')}{si('t.print.show',rw('Meena Devi, 63 F','3 medicines',P2)+rw('Arjun Mehta, 29 M','2 medicines',P2))}{si('t.fu.show',rw('Kavita Joshi','Due today',tx('Send reminder'))+rw('Suresh Nair','2 days late',tx('Send reminder')))}
<div style="margin-top:auto;padding-top:24px;display:flex;flex-wrap:wrap;gap:0 24px">{ln('Checkin','Self check-in QR')}{ln('Tv','Waiting room TV')}</div></section>'''
js=PJS+'''
const WHO = { a: ['Ramesh Kulkarni', '62 M'], b: ['Sunita Kulkarni', '58 F'], c: ['', ''] };
class Component extends DCLogic {
state = { calls: 0, show: 20, fresh: '', w: 1366, m: 'b', how: 'cash', got: '', fee: '500', name: WHO.b[0], age: WHO.b[1], v: false, next: 16, tab: 'wait', open: '', now: { t: 'A-12', n: 'Ramesh Verma, 48 M' }, queue: [{ t: 'A-13', n: 'Meera Iyer, 34 F', w: '24 min', cash: 0, upi: 500, due: 0 }, { t: 'A-14', n: 'Kabir Joshi, 8 M', w: '18 min', cash: 500, upi: 0, due: 0 }, { t: 'A-15', n: 'Vikram Rao, 41 M', w: '12 min', cash: 0, upi: 0, due: 500 }].concat(Array.from({ length: this.props.rows ?? 0 }, (_, i) => ({ t: 'B-' + (i + 1), n: 'Test patient ' + (i + 1), w: i + ' min', cash: 500, upi: 0, due: 0 }))) };
'''+PHONE+'''
renderVals() {
const s = this.state, m = {}, f = {}, t = {}, set = {}, need = num(s.fee), p = settle(need, s.how, s.got);
for (const k of ['a', 'b', 'c']) m[k] = pick(s.m === k, () => this.setState({ m: k, name: WHO[k][0], age: WHO[k][1] }));
for (const k of ['cash', 'upi', 'split', 'later']) f[k] = pick(s.how === k, () => this.setState({ how: k, got: '' }));
for (const k of ['name', 'age', 'got', 'fee']) set[k] = (e) => this.setState({ [k]: e.target.value });
for (const k of ['wait', 'print', 'fu']) t[k] = { ...pick(s.tab === k, () => this.setState({ tab: k })), show: s.tab === k };
const rm = (i) => s.queue.filter((_, j) => j !== i), callI = (i) => () => s.queue[i] && this.setState({ fresh: '', calls: s.calls + 1, now: { t: s.queue[i].t, n: s.queue[i].n }, queue: rm(i) });
return { '''+BASE+''' m, f, t, set, name: s.name, age: s.age, got: s.got, fee: s.fee, needT: String(need), isCash: s.how === 'cash', isSplit: s.how === 'split', restT: String(p.upi), note: noteOf(p, s.how), noteFg: p.due ? '#7A4B00' : p.back ? '#1D3FA8' : '#565D6B', n500: () => this.setState({ got: '500' }), n1000: () => this.setState({ got: '1000' }),
noV: !s.v, hasV: s.v, vit: () => this.setState({ v: true }), next: 'A-' + s.next, n: s.queue.length, now: s.now, odd: s.calls % 2 === 0, even: s.calls % 2 === 1, call: callI(0),
give: () => this.setState({ fresh: 'A-' + s.next, next: s.next + 1, got: '', tab: 'wait', queue: [...s.queue, { t: 'A-' + s.next, n: (s.name || 'New patient') + (s.age ? ', ' + s.age : ''), w: 'Just now', ...p }] }),
hasMore: s.queue.length > s.show, moreN: s.queue.length - s.show, lastT: s.queue.length ? s.queue[s.queue.length - 1].t : '', showMore: () => this.setState({ show: s.show + 20 }),
queue: s.queue.slice(0, s.show).map((x, i) => { const paid = x.cash + x.upi, by = x.cash && x.upi ? 'Split' : x.cash ? 'Cash' : 'UPI'; return { ...x, an: s.fresh === x.t ? 'in .2s ease-out both' : 'none', open: s.open === x.t, moreT: s.open === x.t ? 'Close' : 'More', more: () => this.setState({ open: s.open === x.t ? '' : x.t }), p1: x.due ? inr(x.due) + ' due' : by + ' ' + inr(paid), pw: x.due ? '600' : '400', pc: x.due ? '#7A4B00' : '#14171F', call: callI(i), skip: () => this.setState({ queue: [...rm(i), s.queue[i]] }), del: () => this.setState({ queue: rm(i) }) }; }) };
}
}'''
page('Reception','Front desk',shell('Front desk',f'<div style="display:flex;flex-wrap:wrap;flex:1;align-items:stretch">{form}{q}</div>','Priya Nair, reception'),js,1366,768,{'phone':{'editor':None},'rows':{'editor':None}})
