from app import *
# shared payment block: amount to pay, how, cash received, change or due
op=lambda k,t:f'<button type="button" onClick="{{{{ {k}.go }}}}" aria-pressed="{{{{ {k}.on }}}}" style="{CTL};cursor:pointer;font-weight:{{{{ {k}.fw }}}};color:{{{{ {k}.fg }}}};white-space:nowrap;border-bottom:{{{{ {k}.bd }}}}">{t}</button>'
def payblock(ms): return f'''<div role="group" aria-label="How they pay" style="display:flex;flex-wrap:wrap;gap:0 22px">{''.join(op('f.'+k,t) for k,t in ms)}</div>
{si('isCash',f'<div style="display:flex;align-items:flex-end;gap:18px;margin-top:10px">{inp("got","Cash received, ₹","","flex:1",at("placeholder","needT")+" inputmode=numeric","got")}{tx("₹500",at("onClick","n500"))}{tx("₹1,000",at("onClick","n1000"))}</div>','true')}
{si('isSplit',f'<div style="display:flex;gap:20px;margin-top:10px">{inp("gc","Cash, ₹","","flex:1","inputmode=numeric","got")}<div style="flex:1;min-width:0"><span style="display:block;font-size:15px;line-height:1.5;color:{MUT}">Rest by UPI, ₹</span><span style="display:block;font-size:17px;font-weight:500;line-height:38px">{{{{ restT }}}}</span></div></div>')}
<p aria-live="polite" style="margin:8px 0 0;font-size:17px;line-height:1.4;font-weight:600;min-height:24px;color:{{{{ noteFg }}}}">{{{{ note }}}}</p>'''
PJS='''const num = (x) => Math.round(Number(String(x).replace(/[^0-9.]/g, '')) || 0), inr = (n) => '₹' + n.toLocaleString('en-IN');
const settle = (need, how, got) => { const g = num(got), blank = String(got).trim() === '';
if (how === 'cash') { const c = blank ? need : Math.min(g, need); return { cash: c, upi: 0, due: need - c, back: Math.max(0, g - need) }; }
if (how === 'split') { const c = Math.min(g, need); return { cash: c, upi: need - c, due: 0, back: 0 }; }
return how === 'later' ? { cash: 0, upi: 0, due: need, back: 0 } : { cash: 0, upi: need, due: 0, back: 0 }; };
const noteOf = (p, how) => p.back ? 'Give back ' + inr(p.back) : p.due ? inr(p.due) + ' stays due' : how === 'split' ? inr(p.cash) + ' cash and ' + inr(p.upi) + ' UPI' : '';
const pick = (on, go) => ({ go, on: on ? 'true' : 'false', bd: on ? '2px solid #1D3FA8' : '2px solid transparent', fw: on ? '600' : '400', fg: on ? '#14171F' : '#565D6B' });'''
