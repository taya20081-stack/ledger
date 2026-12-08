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
            expect(a.q('.home-cash')).to_have_count(0)
            expect(a.q('.home-recon .chip')).to_have_count(0)
            tabbar=a.q('.tabbar')
            add=tabbar.locator('.tab.add')
            expect(add).to_have_accessible_name('記錄（再點一次新增）')
            expect(add).to_have_text('')
            expect(add.locator('.plus svg')).to_be_visible()
            assert tabbar.evaluate("""nav=>{
                const buttons=[...nav.querySelectorAll('button')],bars=buttons.map(b=>b.getBoundingClientRect());
                const mid=r=>(r.left+r.right)/2,icon=buttons[2].querySelector('.plus').getBoundingClientRect(),box=nav.getBoundingClientRect();
                return buttons.map(b=>b.getAttribute('aria-label')).join('|')==='帳戶總覽|專案總覽|記錄（再點一次新增）|報表|設定'&&
                       Math.abs(mid(icon)-mid(box))<1&&bars.every(b=>Math.abs(b.top-bars[0].top)<1)&&
                       icon.width>=44&&icon.top>=box.top&&icon.bottom<=box.bottom;
            }""")
            add.tap()
            expect(a.q('#sheet.ed .sh h2')).to_have_text('記一筆')
            a.close()
            expect(a.q('#sheet')).to_have_count(0)
            # 上一版留下的快篩值不應悄悄隱藏資料。
            page.evaluate("S.homeAcctFilter='現金';S.settings.homeProj='其他專案';render()")
            expect(a.q('.home-recon [data-id="b2expense"]')).to_be_visible()
            expect(a.q('.home-recon [data-id="單筆"]')).to_be_visible()
            screenshot(page,'01-記錄頁移除篩選')
            for view,tab in (('more','more'),('accts','accts'),('proj','proj'),('stats','stats')):
                a.view(view)
                active = a.q('.tab[data-v].on')
                expect(active).to_have_count(1)
                expect(active).to_have_attribute('data-v',tab)
                expect(active).to_have_attribute('aria-current','page')
                # 純白清新版：選中分頁不加底色塊，改用強調色圖示＋較粗字，仍需和未選中分頁明顯不同。
                assert active.evaluate("e=>{const o=document.querySelector('.tab[data-v]:not(.on)'),st=x=>getComputedStyle(x.querySelector('svg')).stroke;return st(e)!==st(o)&&+getComputedStyle(e).fontWeight>+getComputedStyle(o).fontWeight}")
                if view=='more':
                    expect(a.q('#main [data-p="search"]')).to_have_count(0)
                    screenshot(page,'05-更多隱藏搜尋和分頁深色')
            a.view('home')
            a.tap('#main [data-p="search"]')
            expect(a.q('.tab.add')).to_have_attribute('aria-current','location')
            a.tap('#main [data-act="back"]')
            a.hold('#day-pick','#date-picker')
            picker=a.q('#date-picker')
            header=picker.locator('.date-controls')
            expect(picker.locator('.twhd')).to_have_count(0)
            close=header.locator('.date-close');today=header.locator('.date-today')
            month=header.locator('[data-month-title]');start=month.inner_text()
            left,center,right=[x.bounding_box() for x in (close,month,today)]
            assert left['x']<center['x']<right['x'] and all(x['height']>=44 for x in (left,right))
            assert abs(left['y']-right['y'])<1
            screenshot(page,'03-日期視窗同一列')
            a.tap('#date-picker [data-month="-1"]')
            expect(month).not_to_have_text(start)
            close.tap();expect(picker).to_have_count(0)
            a.hold('#day-pick','#date-picker');today.tap();expect(picker).to_have_count(0)
            expect(a.q('#day-pick')).to_have_attribute('value', page.evaluate('TODAY()'))
            # 帳戶頁取台灣當月，不受記錄頁選到過去日期影響。
            page.evaluate('setDay(addDays(TODAY(),-45))')
            a.view('accts')
            expect(a.q('#main .home-cash')).to_be_visible()
            assert page.evaluate("""()=>{
                const n=document.querySelector('#main .home-cash');
                const exp=n.querySelectorAll('.cash-io strong'),ym=TODAY().slice(0,7);
                const sums=sumPeriod(r=>r.dt.startsWith(ym));
                // 淨資產在最上面，現金流緊接在後（使用者 2026-12-06 要求）
                return n.previousElementSibling?.matches('.sum')&&n.previousElementSibling.previousElementSibling?.tagName==='HEADER'&&
                       exp[0].textContent===fmt(sums.inc)&&exp[1].textContent===fmt(sums.exp);
            }""")
            screenshot(page,'02-帳戶頁頂端現金流')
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
            # 兩頁式：主類別列表不含子類別，點進去才是子類別頁
            expect(a.q('#catList .subrow')).to_have_count(0)
            i=page.evaluate("S.cats[S.catTab||'exp'].findIndex(c=>c.subs.length>=4)")
            a.tap(f'#catList .catrow-main[data-i="{i}"]')
            card=a.q('.catsub');rs=card.locator('.subrow');rs.first.scroll_into_view_if_needed()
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
