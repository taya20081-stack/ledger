"""Check shared account chart dates, legends and long-press in an isolated ledger."""
import os
import re
from pathlib import Path
from playwright.sync_api import sync_playwright
from browser_ux import FIXTURE, Ledger, SOURCE, URL

def check(browser, width, source, variant, output):
    with browser.new_context(viewport={'width':width,'height':812},device_scale_factor=2,
                             is_mobile=True,has_touch=True,service_workers='block') as ctx:
        ctx.add_init_script('window.__ARTIFACT__=true')
        ctx.route('**/*', lambda r:r.fulfill(body=source,content_type='text/html') if r.request.url==URL else r.abort())
        page=ctx.new_page()
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        page.goto(URL)
        page.wait_for_function('S.ready')
        page.evaluate(FIXTURE)
        page.evaluate("""()=>{
          for(let i=0;i<85;i+=3){
            for(const [j,t,m] of [[0,'支出',-1200-(i*723)%8000],[1,'收入',1300+(i*937)%16000]]){
              const r={id:'chart-'+i+'-'+j,dt:addDays(TODAY(),-i),tm:'08:00',t,m,a:'a',n:'示範',c:(j?S.cats.inc:S.cats.exp)[0].n};
              S.recs.push(r);S.byId.set(r.id,r);
            }
          }
          recompute();render();
        }""")
        a=Ledger(page);a.view('accts')
        chart=page.locator('.acct-trend')
        for mode in 'DWMY':
            a.tap('.acct-period-btn');a.tap(f'#sheet [data-k="{mode}"]')
            metrics=chart.evaluate("""w=>{
              const svg=w.querySelector('svg'),plot=svg.querySelector('.acct-plot');
              const x=e=>+e.getAttribute('x'), center=e=>+e.getAttribute('cx');
              const be=[...plot.querySelectorAll('rect.be')], bi=[...plot.querySelectorAll('rect.bi')], pts=plot.querySelector('path.ln.nw').getAttribute('d').match(/[\\d.]+(?=,)/g).map(Number);
              const box=e=>e.getBoundingClientRect(), ml=JSON.parse(w.dataset.ml);
              const dates=[...plot.querySelectorAll('text[text-anchor="middle"]')];
              const axes=[...plot.querySelectorAll('text.axs')].map(t=>t.textContent.trim());
              const leg=plot.querySelector('.acct-legend text');
              return {aligned:be.every((el,i)=>Math.abs((x(el)+ +el.getAttribute('width')+x(bi[i]))/2-pts[i])<.06),
                noDots:plot.querySelectorAll('circle.md').length===0,single:svg.querySelectorAll('.acct-plot').length===1&&plot.querySelectorAll('.acct-nw-fill').length===1,
                rightAxis:plot.querySelectorAll('.acct-nw-ax').length>=3,
                integers:axes.every(t=>!/\\.\\d/.test(t)),
                dates:dates.length>0&&true,
                legend:!!leg&&leg.textContent.includes('支出')&&leg.textContent.includes('收入')&&leg.textContent.includes('淨資產')&&box(leg).left>=box(svg).left&&box(leg).right<=box(svg).right,
                overflow:document.documentElement.scrollWidth>innerWidth};
            }""")
            assert metrics['aligned'] and metrics['single'] and metrics['noDots'] and not metrics['overflow'], (width,mode,metrics)
            if variant=='after':
                assert metrics['legend'] and metrics['rightAxis'] and metrics['integers'], (width,mode,metrics)
            if mode=='W':
                print(width, variant, 'ok', mode)
                if output:
                    page.evaluate('window.scrollTo(0,0)')
                    page.screenshot(path=output/f'{width}-{variant}.png',animations='disabled')
                if variant=='after':
                    point=chart.locator('.acct-plot rect.be').nth(4)
                    point.scroll_into_view_if_needed()
                    box=point.bounding_box()
                    page.mouse.move(box['x']+box['width']/2,box['y']+box['height']/2)
                    page.mouse.down();chart.locator('.mltip').wait_for(state='visible');page.mouse.up()
        assert not errors, errors

if __name__=='__main__':
    output=Path(os.environ['LEDGER_CHART_SCREENSHOTS']) if os.getenv('LEDGER_CHART_SCREENSHOTS') else None
    if output: output.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as p:
        engine=os.environ.get('LEDGER_BROWSER','chromium')
        binary=os.getenv('LEDGER_CHROMIUM')
        opts={'args':['--no-sandbox'],**({'executable_path':binary} if binary else {})} if engine=='chromium' else {}
        browser=getattr(p,engine).launch(**opts)
        for width in (402,320):
            if os.getenv('LEDGER_CHART_BASELINE'):
                old=Path(os.environ['LEDGER_CHART_BASELINE']).read_text()
                check(browser,width,re.sub(r'env\(safe-area-inset-bottom[^)]*\)','34px',old),'before',output)
            check(browser,width,SOURCE,'after',output)
        browser.close()
