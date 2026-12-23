"""Exercise the More -> Merchants route without production data."""
import os
from pathlib import Path
from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright

def run(page):
    page.goto(URL)
    page.wait_for_function('S.ready',timeout=5000)
    page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      const td=TODAY(), first=td.slice(0,7)+'-01', next=addMonths(first,1);
      const last=addDays(next,-1), prev=addDays(first,-1);
      const rec=(id,n,dt,sh,m)=>({...S.recs[0],id,n,dt,sh,m});
      S.recs=[rec('a1','月初購物',first,'示範超市',-180),
        rec('a2','月底採買',last,'示範超市',-320),
        rec('a3','午餐',first,'示範餐廳',-120),
        rec('n1','無商家紀錄甲',first,'',-50),rec('n2','無商家紀錄乙',last,'',-60),
        rec('p1','上月採買',prev,'示範超市',-75),
        rec('f1','下月採買',next,'示範超市',-99)];
      S.byId=new Map(S.recs.map(r=>[r.id,r]));recompute();render();
    }""")
    ui=Ledger(page)
    ui.tap('.tabbar [data-v="more"]')
    entry=page.locator('#main [data-p="merchants"]')
    expect(entry).to_contain_text('按月查看商家紀錄')
    if os.getenv('LEDGER_MERCHANT_PREVIEW'):
        entry.scroll_into_view_if_needed()
        page.screenshot(path=str(Path(os.environ['LEDGER_MERCHANT_PREVIEW'])/'more.png'),animations='disabled')
    ui.tap('#main [data-p="merchants"]')
    expect(page.locator('#main h1')).to_have_text('商家')
    expect(page.locator('#main [data-act="merchant-open"]')).to_have_count(3)
    expect(page.locator('#main [data-shop=""]')).to_contain_text('2 筆紀錄')
    if os.getenv('LEDGER_MERCHANT_PREVIEW'):
        page.screenshot(path=str(Path(os.environ['LEDGER_MERCHANT_PREVIEW'])/'商家按月查看.png'),animations='disabled')
    ui.tap('[data-act="merchant-month-step"][data-d="-1"]')
    ui.tap('#main h1 .merchant-title')
    expect(page.locator('#merchant-month')).to_contain_text(page.evaluate("Number(TODAY().slice(5,7))+' 月'"))
    expect(page.locator('#main [data-act="merchant-open"]')).to_have_count(3)
    assert page.locator('#main h1 .merchant-title').bounding_box()['height']>=44
    ui.tap('#main [data-shop=""]')
    expect(page.locator('#main h1')).to_have_text('無商家')
    expect(page.locator('#main [data-id="n1"]')).to_be_visible()
    expect(page.locator('#main [data-id="n2"]')).to_be_visible()
    ui.tap('#main [data-act="back"]')
    ui.tap('#main [data-shop="示範超市"]')
    expect(page.locator('#main h1')).to_have_text('示範超市')
    expect(page.locator('#main [data-id="a1"]')).to_be_visible()
    expect(page.locator('#main [data-id="a2"]')).to_be_visible()
    expect(page.locator('#main [data-id="a3"], #main [data-id="p1"], #main [data-id="f1"], #main [data-id="n1"]')).to_have_count(0)
    expect(page.locator('#main svg .ax, #main canvas')).to_have_count(0)
    if os.getenv('LEDGER_MERCHANT_PREVIEW'):
        page.screenshot(path=str(Path(os.environ['LEDGER_MERCHANT_PREVIEW'])/'商家當月明細.png'),animations='disabled')
    ui.tap('[data-act="merchant-month-step"][data-d="-1"]')
    expect(page.locator('#main [data-id="p1"]')).to_be_visible()
    ui.tap('#main [data-id="p1"]')
    expect(page.locator('#sheet.ed')).to_be_visible()
    ui.close()
    expect(page.locator('#main [data-id="p1"]')).to_be_visible()
    ui.tap('[data-act="merchant-month-today"]')
    expect(page.locator('#main [data-id="a2"]')).to_be_visible()
    cal='[data-act="merchant-calendar"]'
    assert page.locator(cal).bounding_box()['x']>page.locator('[data-d="1"][data-act="merchant-month-step"]').bounding_box()['x']
    assert page.locator(cal).bounding_box()['width']>=44
    ui.tap('[data-d="1"][data-act="merchant-month-step"]')
    expect(page.locator('#main [data-id="f1"]')).to_be_visible()
    ui.tap('#merchant-month')
    expect(page.locator('#main [data-id="a2"]')).to_be_visible()
    ui.tap('[data-d="-1"][data-act="merchant-month-step"]')
    expect(page.locator('#main [data-id="p1"]')).to_be_visible()
    ui.tap('#main h1 .merchant-title')
    expect(page.locator('#main [data-id="a2"]')).to_be_visible()
    ui.tap(cal)
    expect(page.get_by_role('dialog',name='選擇月份')).to_be_visible()
    expect(page.locator('#merchant-picker [aria-pressed="true"]')).to_have_count(1)
    initial=page.locator('#merchant-month').text_content()
    ui.tap('#sheet [data-act="close-sheet"]')
    expect(page.locator('#merchant-month')).to_have_text(initial)
    ui.tap(cal)
    ui.tap('#merchant-picker [aria-label="上一年"]')
    ui.tap('#merchant-picker [data-act="merchant-calendar-pick"]:nth-child(3)')
    expect(page.locator('#sheet')).to_have_count(0)
    expect(page.locator('#main .empty')).to_contain_text('沒有符合')
    ui.tap('[data-act="merchant-month-today"]')
    page.set_viewport_size({'width':320,'height':700})
    assert page.evaluate('document.documentElement.scrollWidth===innerWidth')
    assert page.locator('#merchant-month').bounding_box()['width']>50
    ui.tap('#main [data-act="back"]')
    expect(page.locator('#main h1')).to_have_text('商家')
    ui.tap('#main [data-act="back"]')
    expect(page.locator('#main h1')).to_have_text('設定')

if __name__=='__main__':
    with sync_playwright() as p:
        engine=os.getenv('LEDGER_BROWSER','chromium')
        opts={'executable_path':os.environ['LEDGER_CHROMIUM'],'args':['--no-sandbox']} if engine=='chromium' and os.getenv('LEDGER_CHROMIUM') else {}
        b=getattr(p,engine).launch(**opts)
        c=b.new_context(viewport={'width':402,'height':812},has_touch=True,is_mobile=True,device_scale_factor=2,service_workers='block',locale='zh-TW',timezone_id='Asia/Taipei')
        c.add_init_script('window.__ARTIFACT__=true')
        c.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
        page=c.new_page();errors=[];page.on('pageerror',lambda e:(errors.append(str(e)),print(e,flush=True)))
        run(page)
        assert not errors,errors
        b.close()
        print(engine,'PASS: menu, full month bounds, merchant filter, edit/back, empty state, narrow width')
