from lib import *
CTL=f'height:38px;box-sizing:border-box;border:0;border-bottom:1px solid #7A8293;border-radius:0;background:transparent;color:{INK};font:500 17px/1.2 Mukta,sans-serif;padding:0'
def at(ev,h): return f'{ev}="{{{{ {h} }}}}"'
def b(t,k='s',a='',x=''): return btn(t,k,'font-size:16px;'+x,a,42)
def tx(t,a='',x=''): return f'<button type="button" {a} style="border:0;background:transparent;padding:0;height:42px;font:600 16px/1.2 Mukta,sans-serif;color:{PEN};cursor:pointer;white-space:nowrap;{x}">{t}</button>'
def inp(id,l,v='',x='',a='',hole=None):
    val=f'value="{{{{ {hole} }}}}" onChange="{{{{ set.{hole} }}}}"' if hole else f'value="{v}"'
    return f'<div style="min-width:0;{x}"><label for="{id}" style="display:block;font-size:15px;line-height:1.5;color:{MUT}">{l}</label><input id="{id}" {val} {a} style="{CTL};width:100%"></div>'
def sel(l,opts,x='',a='',show=False):
    s=f'<select aria-label="{l}" {a} style="{CTL};{"" if show else "border-bottom:0;font-weight:600;font-size:16px;height:42px;"}{x}">'+''.join(f'<option>{o}</option>' for o in opts)+'</select>'
    return f'<div style="min-width:0;{x}"><span style="display:block;font-size:15px;line-height:1.5;color:{MUT}">{l}</span>{s.replace(x,"width:100%") if x else s}</div>' if show else s
def h1(t): return f'<h1 style="margin:0;{D};font-weight:700;font-size:28px;line-height:1.2;padding-top:3px">{t}</h1>'
def h2(t,x=''): return f'<h2 style="margin:0 0 10px;font:600 18px/1.3 Mukta,sans-serif;{x}">{t}</h2>'
def sm(t,c=MUT): return f'<span style="font-size:15px;line-height:1.4;color:{c}">{t}</span>'
def flag(t,c=RED): return f'<strong style="font-weight:600;color:{c}">{t}</strong>'
def head(t,*r): return f'<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 24px;margin-bottom:20px"><div style="margin-right:auto">{h1(t)}</div>{"".join(r)}</div>'
def table(cols,rows,minw=620):
    n=len(cols);o=f'<div style="overflow-x:auto"><table style="width:100%;min-width:{minw}px;border-collapse:separate;border-spacing:0"><thead><tr>'
    al=lambda c:'right' if c[0].startswith('>') else 'left'
    for c in cols: o+=f'<th scope="col" style="width:{c[1]}%;text-align:{al(c)};font-weight:400;font-size:15px;color:{MUT};padding:8px 12px;background:{WASH}">{c[0].lstrip(">") or "<br>"}</th>'
    o+='</tr></thead><tbody>'
    for r in rows:
        o+='<tr>'
        for i,v in enumerate(r):
            t=f'{"th scope=%srow%s"%(chr(34),chr(34)) if i==0 else "td"}'
            o+=f'<{t} style="text-align:{al(cols[i])};font-weight:400;font-size:16px;line-height:1.35;padding:9px 12px;border-bottom:1px solid #ECEEF2;vertical-align:middle;font-variant-numeric:tabular-nums">{v}</{t.split()[0]}>'
        o+='</tr>'
    return o+'</tbody></table></div>'
nm=lambda a,c='':f'<strong style="font-weight:600;font-size:17px">{a}</strong>'+(f'<br>{sm(c)}' if c else '')
def tabs(ids): return '<div style="display:flex;gap:24px;overflow-x:auto;margin-bottom:18px">'+''.join(f'<button type="button" onClick="{{{{ t.{i}.go }}}}" aria-pressed="{{{{ t.{i}.on }}}}" style="border:0;border-bottom:2px solid {{{{ t.{i}.bd }}}};background:transparent;height:38px;padding:0;font:600 17px/1 Mukta,sans-serif;color:{{{{ t.{i}.fg }}}};cursor:pointer;white-space:nowrap">{n}</button>' for i,n in ids)+'</div>'
def tab(i,c,first=False): return si(f't.{i}.show',f'<div class="in">{c}</div>','true' if first else 'false')
NAV=[('Front desk','Reception'),('Consultation','Consult'),('Patients','Patients'),('Appointments','Appointments'),('Billing','Billing'),('Templates','Templates'),('Pharmacy','Pharmacy'),('Lab','Lab'),('Overview','Overview'),('Settings','Settings')]
def shell(cur,main,who='Dr. Ananya Sharma',nav=NAV,top='Arogya Care',hi=768,links=True):
    it=''.join(f'<a href="{f}.dc.html" style="flex:none;display:flex;align-items:center;min-height:42px;padding:0 12px;color:{PEN if n==cur else INK};font-weight:{700 if n==cur else 400};font-size:16px;line-height:1.2;text-decoration:none;white-space:nowrap">{n}</a>' if links else f'<button type="button" onClick="{{{{ n.{f}.go }}}}" style="flex:none;border:0;text-align:left;min-height:42px;padding:0 12px;background:transparent;color:{{{{ n.{f}.fg }}}};font:{{{{ n.{f}.fw }}}} 16px/1.2 Mukta,sans-serif;cursor:pointer;white-space:nowrap">{n}</button>' for n,f in nav)
    return f'''<div style="{B};color:{INK};background:#fff;width:100%;min-height:{hi}px;display:flex;flex-wrap:wrap;align-items:stretch">
<div style="flex:1 1 172px;min-width:0;box-sizing:border-box;background:{SIDE};padding:16px 10px;display:flex;flex-direction:column;gap:10px"><div style="padding:2px 12px 4px;display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:0 12px">{soma(27)}{sm(top)}</div><nav aria-label="Main" style="display:flex;flex-direction:{{{{ navDir }}}};gap:2px;overflow-x:auto">{it}</nav><div style="margin-top:auto;padding:0 12px;display:{{{{ whoShow }}}}">{sm(who)}</div></div>
<div style="flex:999 1 700px;min-width:0;display:flex;flex-direction:column">{main}</div></div>'''
def pad(c): return f'<main style="padding:20px 24px 28px;box-sizing:border-box;min-width:0">{c}</main>'
def split(a,c,ra='999 1 560px',rc='1 1 320px'): return f'<div style="display:flex;flex-wrap:wrap;flex:1;align-items:stretch"><main style="flex:{ra};min-width:0;box-sizing:border-box;padding:20px 24px 28px">{a}</main><aside style="flex:{rc};min-width:0;box-sizing:border-box;padding:20px 28px 28px;background:{WASH}">{c}</aside></div>'
BASE='''colL: this.isPhone() ? '0' : '1px solid #D9DCE3', rowT: this.isPhone() ? '1px solid #D9DCE3' : '0', navDir: this.isPhone() ? 'row' : 'column', whoShow: this.isPhone() ? 'none' : 'block','''
def tabjs(ids,first=None):
    return 'class Component extends DCLogic {\nstate = { w: 1366, tab: this.props.tab ?? "'+(first or (ids[0] if ids else ''))+'" };\n'+PHONE+'\nrenderVals() { const t = {}; for (const k of '+json.dumps(ids)+''') { const on = this.state.tab === k; t[k] = { go: () => this.setState({ tab: k }), show: on, on: on ? 'true' : 'false', bd: on ? '#1D3FA8' : 'transparent', fg: on ? '#14171F' : '#565D6B' }; } return { t, '''+BASE+''' }; }
}'''
PP={'phone':{'editor':None},'tab':{'editor':None}}

import random
def wave(n=36,h=30,c=PEN,state=''):
    g=random.Random(7)
    return f'<span aria-hidden="true" style="flex:1 1 90px;min-width:0;height:{h}px;display:flex;align-items:center;justify-content:space-between;overflow:hidden">'+''.join(f'<span class="bar" style="flex:none;width:3px;height:{round(h*(.35+.65*g.random()))}px;background:{c};animation-duration:{round(.38+.5*g.random(),2)}s;animation-delay:-{round(g.random(),2)}s;{state}"></span>' for _ in range(n))+'</span>'
sk=lambda w,h=14,x='':f'<span style="display:block;width:{w};height:{h}px;background:{BAND};{x}"></span>'
spin=lambda c='#fff',s=18:f'<svg class="spin" width="{s}" height="{s}" viewBox="0 0 18 18" aria-hidden="true" style="display:block;flex:none"><circle cx="9" cy="9" r="7" fill="none" stroke="{c}" stroke-opacity=".3" stroke-width="2"></circle><path d="M9 2a7 7 0 0 1 7 7" fill="none" stroke="{c}" stroke-width="2"></path></svg>'
tickS=lambda c=PEN,s=20:f'<svg class="tick" width="{s}" height="{s}" viewBox="0 0 20 20" aria-hidden="true" style="flex:none"><path d="M3 10.5l4.5 4.5L17 5.5" fill="none" stroke="{c}" stroke-width="2.6"></path></svg>'
