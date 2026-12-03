"""B2 mobile UI regression, with an isolated sample ledger. No live writes."""
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from browser_ux import FIXTURE, Ledger, SOURCE, URL

output=os.getenv('LEDGER_B2_SCREENSHOTS')

def screenshot(page,name):
    if output:
        Path(output).mkdir(parents=True,exist_ok=True)
        page.screenshot(path=Path(output)/f'{name}.png',animations='disabled')

def run():
    with sync_playwright() as p:
        opts={'args':['--no-sandbox']}
        if os.getenv('LEDGER_CHROMIUM'):opts['executable_path']=os.environ['LEDGER_CHROMIUM']
        browser=p.chromium.launch(**opts)
        with browser.new_context(viewport={'width':402,'height':874},device_scale_factor=2,
                                 is_mobile=True,has_touch=True,service_workers='block') as ctx:
            ctx.add_init_script('window.__ARTIFACT__=true')
            ctx.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
            page=ctx.new_page()
            errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(URL);page.wait_for_function('S.ready');page.evaluate(FIXTURE)
            page.evaluate("""()=>{
                S.accts[0].name='日常錢包';S.accts[1].name='生活存款';S.accts[2].name='美元帳戶';
                S.accts.push({id:'b2card',name:'日常信用卡',grp:'信用卡',cur:'TWD',init:0});
                let r={id:'b2expense',dt:TODAY(),t:'支出',m:-1280,tm:'19:30',a:'b2card',n:'家庭採買',c:S.cats.exp[0].n};
                S.byId.set(r.id,r);S.recs.push(r);recompute();render();
            }""")
            a=Ledger(page)
            expect(a.q('.home-cash')).to_be_visible()
            expect(a.q('.home-recon')).not_to_contain_text('常用帳戶')
            expect(a.q('.home-recon')).not_to_contain_text('預算')
            assert page.evaluate("""()=>{
                const exp=document.querySelectorAll('.home-cash-totals strong'), ym=S.day.slice(0,7);
                const sums=sumPeriod(r=>r.dt.startsWith(ym));
                return exp[0].textContent===fmt(sums.inc)&&exp[1].textContent===fmt(sums.exp);
            }""")
            a.tap('.home-recon [data-k="信用卡"]')
            expect(a.q('.home-recon [data-act="edit-rec"]')).to_have_count(1)
            expect(a.q('.home-recon [data-id="b2expense"]')).to_be_visible()
            a.tap('.home-recon [data-k="all"]')
            expect(a.q('.home-recon [data-act="edit-rec"]').first).to_be_visible()
            expect(a.q('.tab.add .home-add-label')).to_be_visible()
            a.mark('B2 首頁收支與精簡明細')
            screenshot(page,'00-B2首頁')

            a.view('accts')
            row=a.q('.acct-chart-period .seg')
            keys=row.locator('button')
            expect(keys).to_have_count(4)
            boxes=[x.bounding_box() for x in keys.all()]
            outer=a.q('.acct-chart-period').bounding_box()
            assert max(z['width'] for z in boxes)-min(z['width'] for z in boxes)<1
            assert abs(row.bounding_box()['width']-outer['width'])<1
            assert abs((boxes[-1]['x']+boxes[-1]['width'])-(outer['x']+outer['width']))<6
            assert min(z['height'] for z in boxes)>=44
            for mode in ['D','W','Y','M']:
                a.tap(f'.acct-chart-period [data-k="{mode}"]')
                expect(row.locator(f'[data-k="{mode}"]')).to_have_class('on')
            a.mark('四等分選項可逐一切換')
            screenshot(page,'01-帳戶四個選項滿版')

            a.view('cats')
            cards=a.q('#catList .catcard')
            i=next(i for i,x in enumerate(cards.all()) if x.locator('.subrow').count()>=4)
            card=cards.nth(i);rs=card.locator('.subrow');rs.first.scroll_into_view_if_needed()
            loc=[z.bounding_box() for z in rs.all()[:4]]
            assert all(abs(z['x']-loc[0]['x'])<1 for z in loc)
            assert all(a2['y']>a1['y']+a1['height']-1 for a1,a2 in zip(loc,loc[1:]))
            original=rs.evaluate_all('(rows)=>rows.map(r=>r.dataset.sn)')
            head=card.locator('.sub-h').first.bounding_box()
            y0=head['y']+head['height']/2;y1=loc[1]['y']+loc[1]['height']/2+7
            page.mouse.move(head['x']+6,y0);page.mouse.down()
            page.mouse.move(head['x']+6,y1,steps=10);page.mouse.up()
            page.wait_for_function("""([i,a,b])=>S.cats[S.catTab||'exp'][i].subs.slice(0,2).join('|')===[b,a].join('|')""",arg=[i,*original[:2]])
            a.mark('子類別單欄，上下拖曳順序已寫回示意資料')
            screenshot(page,'02-子類別由上往下')

            a.view('home');a.editor();a.tap('#f-amt')
            page.evaluate("""()=>{calcSet('');$('#calc-q').replaceChildren()}""")
            keypad=a.q('#calc')
            expect(keypad).to_be_visible()
            expect(keypad.locator('.calc-q')).to_be_hidden()
            bounds=keypad.bounding_box();grid=keypad.locator('.calc-g').bounding_box()
            assert bounds['x']==0 and bounds['width']==402 and grid['y']-bounds['y']<9
            props=keypad.evaluate('(e)=>{const c=getComputedStyle(e);return [c.borderTopLeftRadius,c.borderTopRightRadius,c.boxShadow]}')
            assert props==['0px','0px','none'],props
            assert min(z.bounding_box()['height'] for z in keypad.locator('[data-ck]').all())>50
            save=a.q('#sheet .efbar').bounding_box()
            assert save['y']+save['height']<=bounds['y']+1,(save,bounds)
            for key in ['1','5','0','+','2','5','=']:
                a.tap(f'#calc [data-ck="{key}"]')
            expect(a.q('#f-amt')).to_have_value('175')
            screenshot(page,'03-計算機按鍵加大')
            a.tap('#calc [data-ck="完成"]')
            expect(keypad).to_be_hidden()
            expect(a.q('[data-act="ef-save"].pri')).to_be_visible()
            assert not errors,errors
            print('B2 四組驗證通過：收支及篩選、帳戶四等分、子類別直排拖曳、計算機尺寸與運算')
        browser.close()

if __name__=='__main__':run()
