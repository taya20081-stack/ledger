"""存檔後篩選頁沒有紀錄時自動返回上一層；帳戶餘額總和不變。"""
import os
from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright

TOTAL = "()=>[...D.bal.values()].reduce((a,b)=>a+b,0)"

def setup(page):
    page.goto(URL)
    page.wait_for_function('S.ready', timeout=5000)
    page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      const rec=(id,sh,p,m)=>({...S.recs[0],id,n:id,sh,p,m,g:''});
      S.recs=[rec('m1','示範餐廳','示範專案',-1242),rec('s1','示範超市','兩筆專案',-10),rec('s2','示範超市','兩筆專案',-20)];
      S.byId=new Map(S.recs.map(r=>[r.id,r]));S.stack=[];S.view='home';recompute();render();
    }""")

def edit(page, ui, rid, field, value, scope='#main'):
    ui.tap(f'{scope} [data-id="{rid}"]')
    expect(page.locator('#sheet.ed')).to_be_visible()
    page.locator(field).select_option(value)
    page.locator('#sheet.ed [data-act="ef-save"]:visible').first.tap()
    expect(page.locator('#sheet.ed')).to_have_count(0)

def run(page):
    ui = Ledger(page)
    # 商家頁：唯一一筆改掉商家 -> 回商家清單
    setup(page); total = page.evaluate(TOTAL)
    page.evaluate("push('merchants',{month:TODAY().slice(0,7),shop:null})")
    ui.tap('#main [data-shop="示範餐廳"]')
    edit(page, ui, 'm1', '#f-sh-sel', '')
    expect(page.locator('#main h1')).to_have_text('商家')
    expect(page.locator('#main [data-shop=""]')).to_be_visible()
    assert page.evaluate(TOTAL) == total
    # 還有其他紀錄 -> 留在原頁
    ui.tap('#main [data-shop="示範超市"]')
    edit(page, ui, 's1', '#f-sh-sel', '')
    expect(page.locator('#main h1')).to_have_text('示範超市')
    expect(page.locator('#main [data-id="s2"]')).to_be_visible()
    # 自己切到沒紀錄的月份 -> 照舊顯示空白說明
    ui.tap('[data-act="merchant-month-step"][data-d="-1"]')
    expect(page.locator('#main .empty')).to_contain_text('沒有符合')
    assert page.evaluate(TOTAL) == total
    # 專案頁
    setup(page); total = page.evaluate(TOTAL)
    page.evaluate("push('projects')")
    ui.tap('#main [data-p="project"][data-id="示範專案"]')
    edit(page, ui, 'm1', '#f-p-sel', '')
    expect(page.locator('#main h1')).to_have_text('專案')
    assert page.evaluate(TOTAL) == total
    # 統計明細視窗與下鑽頁
    for drill in (False, True):
        setup(page); total = page.evaluate(TOTAL)
        page.evaluate("""drill=>{S.view='stats';Object.assign(S.stat,{dim:'shop',tab:'cat',drill:drill?{dim:'shop',v:'示範餐廳'}:null});render()}""", drill)
        key = page.evaluate("Object.keys(STAT_SUB).find(k=>STAT_SUB[k].l.some(r=>r.id==='m1'))")
        page.evaluate('k=>statSubSheet(k)', key)
        edit(page, ui, 'm1', '#f-sh-sel', '', '#sheet')
        expect(page.locator('#sheet')).to_have_count(0)
        assert page.evaluate('S.stat.drill') is None
        assert page.evaluate(TOTAL) == total

if __name__ == '__main__':
    with sync_playwright() as p:
        opts = {'executable_path': os.environ['LEDGER_CHROMIUM'], 'args': ['--no-sandbox']} if os.getenv('LEDGER_CHROMIUM') else {}
        b = p.chromium.launch(**opts)
        c = b.new_context(viewport={'width': 402, 'height': 874}, has_touch=True, is_mobile=True, service_workers='block', locale='zh-TW', timezone_id='Asia/Taipei')
        c.add_init_script('window.__ARTIFACT__=true')
        c.route('**/*', lambda r: r.fulfill(body=SOURCE, content_type='text/html') if r.request.url == URL else r.abort())
        page = c.new_page(); errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
        run(page)
        assert not errors, errors
        b.close()
        print('PASS: merchant, project, stats sheet/drill auto-back; balances unchanged')
