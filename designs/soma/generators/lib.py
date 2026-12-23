import json
INK='#14171F';MUT='#565D6B';LINE='#D9DCE3';WASH='#F1F5FD';SIDE='#E2EAF9';BAND='#DAE5FA';PEN='#1D3FA8';DEEP='#142D7C';TINT='#E6ECFA';RED='#B3261E';REDBG='#FCEBEA';AMB='#7A4B00';AMBBG='#FFF1D0'
D="font-family:'Anek Latin',Mukta,sans-serif"
B="font-family:Mukta,'Noto Sans',sans-serif"
FONT='<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Anek+Latin:wght@400..800&amp;family=Mukta:wght@400;500;600;700&amp;display=swap">'
def btn(t,k='p',x='',a='',h=44):
    s={'p':f'background:{PEN};color:#fff;border:1px solid {PEN}','s':f'background:transparent;color:{PEN};border:0','t':f'background:transparent;color:{PEN};border:1px solid transparent','w':f'background:#fff;color:{DEEP};border:1px solid #fff'}[k]
    return f'<button type="button" {a} style="{s};border-radius:3px;height:{h}px;padding:0 {16 if k in 'pw' else 0}px;font:600 16px/1 Mukta,sans-serif;white-space:nowrap;cursor:pointer;{x}">{t}</button>'
def mark(s=24,c=PEN,bg='#fff'):
    return f'<svg width="{s}" height="{s}" viewBox="0 0 24 24" aria-hidden="true" style="flex:none"><circle cx="12" cy="12" r="11" fill="{c}"></circle><circle cx="15.6" cy="9.6" r="7.4" fill="{bg}"></circle></svg>'
def word(s=22,c=INK):
    return f'<span style="{D};font-weight:750;font-size:{s}px;line-height:1;letter-spacing:-0.01em;color:{c};white-space:nowrap;padding-top:0.12em">SOMA-OS</span>'
def page(name,title,body,js,w,h,props=None,css=''):
    p=dict(props or {});p['$preview']={'width':w,'height':h}
    pj=json.dumps(p,ensure_ascii=False).replace('&','&amp;').replace("'",'&#39;')
    open(f'project/{name}.dc.html','w').write(f'''<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>{title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
{FONT}
<style>
body{{margin:0}}
a{{color:{PEN}}}a:hover{{color:{DEEP}}}
button:hover{{text-decoration:underline;text-underline-offset:4px}}
button:focus-visible,a:focus-visible,select:focus-visible{{outline:2px solid {PEN};outline-offset:3px}}
input:focus,textarea:focus{{outline:0;box-shadow:0 2px 0 {PEN}}}
input::placeholder{{color:#565D6B;opacity:1}}
@keyframes in{{from{{opacity:0;transform:translateY(8px)}}to{{opacity:1;transform:none}}}}
@keyframes level{{from{{transform:scaleY(.14)}}to{{transform:scaleY(1)}}}}
@keyframes wait{{from{{opacity:1}}to{{opacity:.45}}}}
@keyframes spin{{to{{transform:rotate(360deg)}}}}
@keyframes slide{{from{{transform:translateX(-100%)}}to{{transform:translateX(300%)}}}}
@keyframes call{{0%{{opacity:0;transform:translateY(22%)}}30%{{opacity:1;transform:none}}50%{{opacity:.35}}70%{{opacity:1}}85%{{opacity:.35}}100%{{opacity:1}}}}
@keyframes tick{{from{{opacity:0;transform:scale(.5)}}to{{opacity:1;transform:none}}}}
@keyframes fill{{from{{transform:scaleX(0)}}to{{transform:none}}}}
@keyframes feed{{from{{transform:translateY(-100%)}}to{{transform:none}}}}
.in{{animation:in .2s cubic-bezier(.2,.7,.2,1) both}}.tick{{animation:tick .22s cubic-bezier(.2,.7,.2,1) both}}
.bar{{animation:level .6s ease-in-out infinite alternate}}.sk{{animation:wait .9s ease-in-out infinite alternate}}
.spin{{animation:spin .8s linear infinite}}.slide{{animation:slide 1.3s ease-in-out infinite}}.call{{animation:call 1.4s ease-out both}}
button{{transition:transform .09s ease-out}}button:active{{transform:scale(.97)}}
@media (prefers-reduced-motion:reduce){{*{{animation:none!important;transition:none!important}}}}
{css}</style>
</helmet>
{body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{pj}'>
{js}
</script>
</body>
</html>
''')
PHONE='''isPhone() { return this.props.phone ?? (this.state.w < 760); }
componentDidMount() { this.onSize = () => this.setState({ w: window.innerWidth }); window.addEventListener('resize', this.onSize); this.onSize(); }
componentWillUnmount() { window.removeEventListener('resize', this.onSize); }'''

def soma(s=26,c=INK): return f'<span style="{D};font-weight:700;font-size:{s}px;line-height:1;letter-spacing:-0.035em;color:{c}">soma</span>'
def big(t,k='p',a='',x=''): return btn(t,k,'font-size:20px;padding:0 32px;border-radius:10px;'+x,a,64)
def link(t,a='',x=''): return f'<button type="button" {a} style="border:0;background:transparent;padding:0;min-height:44px;font:500 18px/1.3 Mukta,sans-serif;color:{MUT};cursor:pointer;text-align:left;{x}">{t}</button>'
def bar(l,r): return f'<header style="display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px {{{{ side }}}}">{l}{r}</header>'
def si(k,b,on='false'): return f'<sc-if value="{{{{ {k} }}}}" hint-placeholder-val="{{{{ {on} }}}}">{b}</sc-if>'
ROOT=f'{B};color:{INK};background:#fff;width:100%;display:flex;flex-direction:column'
COL='width:100%;max-width:680px;margin:0 auto;box-sizing:border-box;padding:0 24px'
CEN='flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:20px;padding:24px;box-sizing:border-box'
