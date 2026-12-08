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
            a.tap(f'.acct-chart-period [data-k="{mode}"]')
            metrics=chart.evaluate("""w=>{
              const svg=w.querySelector('svg'),top=svg.querySelector('.acct-bars'),bottom=svg.querySelector('.acct-net');
              const x=e=>+e.getAttribute('x'), center=e=>+e.getAttribute('cx');
              const series=[...top.querySelectorAll('rect.be')], inc=[...top.querySelectorAll('rect.bi')];
              const lower=[...bottom.querySelectorAll('circle')];
              const axis=[...bottom.querySelectorAll('text[text-anchor="middle"]')];
              const legends=[top.querySelector('.acct-legend'),bottom.querySelector('.acct-legend')];
              const box=e=>e.getBoundingClientRect();
              const floor=bottom.querySelector(".acct-net-base"),floorLabel=bottom.querySelector(".acct-net-min");
              return {aligned:series.every((el,i)=>Math.abs((x(el)+ +el.getAttribute('width')+x(inc[i]))/2-center(lower[i]))<.01),
                oneAxis:!top.querySelector('text[text-anchor="middle"]')&&axis.length>0,dates:axis.every(e=>lower.some(c=>Math.abs(x(e)-center(c))<=.051)),
                gap:box(bottom.querySelector('.gl:last-of-type').nextElementSibling).top-box(top.querySelector('.gl0').nextElementSibling).bottom,
                legends:legends.every((e,i)=>e&&box(e).left>=box(svg).left&&
                  box(e).right<=box(svg).right&&
                  Math.abs(+e.querySelector('text').getAttribute('x')-(JSON.parse(w.dataset.ml).W-JSON.parse(w.dataset.ml).R-3))<.01&&
                  e.querySelector('text').getAttribute('text-anchor')==='end'&&
                  (i?floor&&e.querySelector('text').textContent.trim()==='━ 淨資產'&&box(e).bottom>box(bottom.querySelector('.gl:last-of-type')).top&&lower.every((point,j)=>box((lower[j+1]||point)).right<box(e).left||box(e).bottom<box(point).top):box(e).bottom<box(top.querySelector('.gl')).top)),
                floor:floorLabel&&floorLabel.textContent&&lower.every(c=>+c.getAttribute('cy')<=+floor.getAttribute('y1')),
                overflow:document.documentElement.scrollWidth>innerWidth};
            }""")
            assert metrics['aligned'] and metrics['oneAxis'] and not metrics['overflow'], (width,mode,metrics)
            if variant=='after':
                assert metrics['legends'] and metrics['dates'] and metrics['floor'] and 7 <= metrics['gap'] <= 15, (width,mode,metrics)
            if mode=='W':
                print(width, variant, 'weekly label clearance (px):', round(metrics['gap'],1))
                if output:
                    page.evaluate('window.scrollTo(0,0)')
                    page.screenshot(path=output/f'{width}-{variant}.png',animations='disabled')
                if variant=='after':
                    point=chart.locator('.acct-net circle').nth(4)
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
