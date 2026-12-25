from pay import *
W=[('Token',56),('Patient',0),('Bill',58),('Cash',70),('UPI, card',78),('Due',56),('',56)]
def row(cells,head=False,x=''):
    o=''
    for i,(c,(n,w)) in enumerate(zip(cells,W)):
        o+=f'<span role="{"columnheader" if head else "cell"}" style="{"flex:1 1 120px" if not w else f"flex:0 0 {w}px"};min-width:0;{"display:{{ wide }};" if i in (0,3,4) else ""}text-align:{"left" if i<2 else "right"}">{c}</span>'
    return f'<div role="row" style="display:flex;align-items:center;gap:12px;font-size:16px;line-height:1.35;font-variant-numeric:tabular-nums;{x}">{o}</div>'
bills=f'''<div style="overflow-x:auto"><div role="table" aria-label="Bills today" style="min-width:0">{row([n or "<br>" for n,_ in W],True,f"color:{MUT};font-size:15px;padding:8px 12px;background:{WASH}")}
<sc-for list="{{{{ bills }}}}" as="x" hint-placeholder-count="7">{row(['{{ x.t }}',nm('{{ x.n }}')+'<br>'+sm('{{ x.what }}'),'{{ x.total }}','{{ x.cashT }}','{{ x.upiT }}',f'<strong style="font-weight:600;color:{AMB}">{{{{ x.dueT }}}}</strong>',tx('{{ x.act }}',at('onClick','x.open'))],x='padding:7px 12px;border-bottom:1px solid #ECEEF2')}</sc-for>
{row(['',nm('Today'),*[f'<strong style="font-weight:600">{{{{ {k} }}}}</strong>' for k in ['tAll','tCash','tUpi']],f'<strong style="font-weight:600;color:{AMB}">{{{{ tDue }}}}</strong>',''],x=f'padding:12px;background:{BAND}')}</div></div>'''
ln=lambda a,v,x='':f'<div style="display:flex;justify-content:space-between;gap:12px;font-size:16px;line-height:1.4;padding:5px 0;font-variant-numeric:tabular-nums;{x}"><span>{a}</span><span>{v}</span></div>'
bigl=lambda a,v:f'<div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;border-top:1px solid {LINE};margin-top:8px;padding:12px 0 6px"><strong style="font-weight:600;font-size:17px">{a}</strong><strong style="{D};font-weight:700;font-size:28px;line-height:1.2">{v}</strong></div>'
tabsB=f'<div style="display:flex;gap:24px;margin-bottom:18px">{op("t.bills","Bills")}{op("t.drawer","Cash drawer")}</div>'
collect=f'''{h1('{{ cur.n }}')}<p style="margin:2px 0 12px">{sm('Token {{ cur.t }}')}</p><sc-for list="{{{{ cur.items }}}}" as="i" hint-placeholder-count="1">{ln('{{ i.n }}','{{ i.a }}')}</sc-for>
{si('owes',bigl('To collect','{{ needR }}')+f'<div style="margin-top:8px">{payblock([("cash","Cash"),("upi","UPI"),("card","Card"),("split","Split")])}</div>'+si('isUpi',f'<div style="width:140px;height:140px;border:1px solid {LINE};display:flex;align-items:center;justify-content:center;text-align:center;font-size:15px;color:{MUT};margin:4px 0 12px">UPI QR code<br>shows here</div>')+btn('{{ takeT }}','p','font-size:17px;width:100%;margin-top:12px',at('onClick','take'),48),'true')}
{si('paid',bigl('Paid','{{ paidR }}')+ln('Cash','{{ cur.cashT }}')+ln('UPI, card','{{ cur.upiT }}')+f'<div style="display:flex;flex-wrap:wrap;gap:4px 22px;margin-top:12px">{b("Print receipt","p")}{b("WhatsApp")}{b("Refund")}</div>')}'''
drawer=f'''<div style="max-width:640px"><sc-for list="{{{{ moves }}}}" as="v" hint-placeholder-count="6"><div style="display:flex;justify-content:space-between;gap:16px;font-size:16px;line-height:1.4;padding:11px 12px;border-bottom:1px solid #ECEEF2;font-variant-numeric:tabular-nums"><span>{{{{ v.n }}}}</span><span>{{{{ v.a }}}}</span></div></sc-for>
<h2 style="margin:26px 0 8px;font:600 17px/1.3 Mukta,sans-serif">Cash paid out</h2><div style="display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px 22px">{inp('ow','What for','','flex:2 1 180px','','why')}{inp('oa','Amount, ₹','','flex:1 1 90px','inputmode=numeric','out')}{b('Add','s',at('onClick','addOut'))}</div></div>'''
count=f'''{h1('Close the day')}<div style="height:14px"></div>{ln('Started with','{{ open }}')}{ln('Cash from patients','{{ tCash }}')}{ln('Cash paid out','{{ outT }}')}{bigl('Should be there','{{ should }}')}<div style="margin-top:10px">{inp('cn','Cash you counted, ₹','','','inputmode=numeric','count')}</div><p aria-live="polite" style="margin:8px 0 16px;font-size:17px;font-weight:600;min-height:24px;color:{{{{ diffFg }}}}">{{{{ diff }}}}</p>{btn('Close the day','p','font-size:17px;width:100%','',48)}<div style="margin-top:6px">{b('Print summary')}</div>'''
top=head('Billing, 24 Dec',b('Export'),b('New bill'))+tabsB
main=split(top+si('t.bills.show',bills,'true')+si('t.drawer.show',drawer),si('t.bills.show',collect,'true')+si('t.drawer.show',count),'999 1 640px','1 1 300px')
js=PJS+'''
const B = (t, n, items, cash, upi) => ({ t, n, items, cash, upi });
const START = [B('A-15', 'Vikram Rao', [['Consultation', 500]], 0, 0), B('A-14', 'Kabir Joshi', [['Consultation', 500]], 500, 0), B('A-13', 'Meera Iyer', [['Consultation', 500]], 0, 500), B('A-12', 'Ramesh Verma', [['Consultation', 500]], 0, 500), B('A-11', 'Meena Devi', [['Consultation', 500], ['ECG', 300]], 500, 300), B('A-10', 'Arjun Mehta', [['Consultation', 500]], 500, 0), B('A-09', 'Kavita Joshi', [['Consultation', 500], ['Dressing', 200]], 700, 0)];
class Component extends DCLogic {
state = { w: 1366, tab: this.props.tab ?? 'bills', bills: START, sel: 'A-15', how: 'cash', got: '', outs: [['Printer paper', 150]], why: '', out: '', count: '' };
'''+PHONE+'''
renderVals() {
const s = this.state, f = {}, t = {}, set = {}, tot = (x) => x.items.reduce((a, i) => a + i[1], 0), dueOf = (x) => tot(x) - x.cash - x.upi, sum = (g) => s.bills.reduce((a, x) => a + g(x), 0), dash = (n) => n ? inr(n) : '-';
const c = s.bills.find((x) => x.t === s.sel), need = dueOf(c), p = settle(need, s.how, s.got), out = s.outs.reduce((a, x) => a + x[1], 0), cash = sum((x) => x.cash), should = 2000 + cash - out, d = num(s.count) - should, blank = !s.count.trim();
for (const k of ['cash', 'upi', 'card', 'split']) f[k] = pick(s.how === k, () => this.setState({ how: k, got: '' }));
for (const k of ['bills', 'drawer']) t[k] = { ...pick(s.tab === k, () => this.setState({ tab: k })), show: s.tab === k };
for (const k of ['got', 'why', 'out', 'count']) set[k] = (e) => this.setState({ [k]: e.target.value });
return { '''+BASE+''' wide: this.isPhone() ? 'none' : 'block', f, t, set, got: s.got, why: s.why, out: s.out, count: s.count,
bills: s.bills.map((x) => ({ t: x.t, n: x.n, what: x.items.map((i) => i[0]).join(', '), total: inr(tot(x)), cashT: dash(x.cash), upiT: dash(x.upi), dueT: dueOf(x) ? inr(dueOf(x)) : '', act: dueOf(x) ? 'Collect' : 'Open', open: () => this.setState({ sel: x.t, how: 'cash', got: '' }) })),
tAll: inr(sum(tot)), tCash: inr(cash), tUpi: inr(sum((x) => x.upi)), tDue: inr(sum(dueOf)),
cur: { n: c.n, t: c.t, items: [...c.items.map((i) => ({ n: i[0], a: inr(i[1]) })), ...(need && c.cash + c.upi ? [{ n: 'Already paid', a: '- ' + inr(c.cash + c.upi) }] : [])], cashT: inr(c.cash), upiT: inr(c.upi) }, owes: need > 0, paid: need <= 0, needR: inr(need), needT: String(need), paidR: inr(c.cash + c.upi),
isCash: s.how === 'cash', isSplit: s.how === 'split', isUpi: s.how === 'upi', restT: String(p.upi), note: noteOf(p, s.how), noteFg: p.due ? '#7A4B00' : p.back ? '#1D3FA8' : '#565D6B', n500: () => this.setState({ got: '500' }), n1000: () => this.setState({ got: '1000' }),
takeT: 'Take ' + inr(p.cash + p.upi) + (s.how === 'split' ? '' : s.how === 'cash' ? ' in cash' : s.how === 'upi' ? ' by UPI' : ' by card'), take: () => this.setState({ got: '', bills: s.bills.map((x) => x.t === s.sel ? { ...x, cash: x.cash + p.cash, upi: x.upi + p.upi } : x) }),
open: inr(2000), outT: '- ' + inr(out), should: inr(should), diff: blank ? '' : d === 0 ? 'Matches' : inr(Math.abs(d)) + (d < 0 ? ' short' : ' extra'), diffFg: d < 0 ? '#B3261E' : '#14171F',
moves: [{ n: 'Started the day with', a: inr(2000) }, ...s.bills.filter((x) => x.cash).reverse().map((x) => ({ n: x.t + ', ' + x.n, a: '+ ' + inr(x.cash) })), ...s.outs.map(([n, a]) => ({ n: 'Paid out: ' + n, a: '- ' + inr(a) }))],
addOut: () => num(s.out) && this.setState({ outs: [...s.outs, [s.why || 'Other', num(s.out)]], why: '', out: '' }) };
}
}'''
page('Billing','Billing',shell('Billing',main,'Priya Nair, reception'),js,1366,768,PP)
