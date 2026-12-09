"""Test investment market routing with synthetic holdings."""
import os
from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright

with sync_playwright() as p:
    opts={'executable_path':os.environ['LEDGER_CHROMIUM'],'args':['--no-sandbox']} if os.getenv('LEDGER_CHROMIUM') else {}
    browser=p.chromium.launch(**opts)
    context=browser.new_context(viewport={'width':402,'height':812},is_mobile=True,has_touch=True,timezone_id='Asia/Taipei',locale='zh-TW',service_workers='block')
    context.add_init_script('window.__ARTIFACT__=true')
    context.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
    page=context.new_page();errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.goto(URL);page.wait_for_function('S.ready');page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      S.rates={...S.rates,r:{...S.rates.r,USD:32,HKD:4}};
      S.settings.hold=[
        {id:'a',pf:'測試組合',code:'1234',cu:'TWD',sh:1,px:123.49,pxd:'2026-12-07'},
        {id:'b',pf:'測試組合',code:'DEMO.A',cu:'USD',sh:1,px:10.515,pxd:'2026-12-08'},
        {id:'c',pf:'測試組合',code:'00700.HK',cu:'HKD',sh:1,px:10,pxd:'2026-12-04'},
        {id:'d',pf:'測試組合',code:'00600L',cu:'TWD',sh:1,px:100,pxd:'2026-12-05'}];
      recompute();render();
    }""")
    before=page.evaluate("JSON.stringify(S.settings.hold)")
    assert page.evaluate("holdingMarketParts().reduce((s,o)=>s+o.v,0)===holdTotal()")
    ui=Ledger(page)
    ui.tap('.tabbar [data-v="more"]');ui.tap('#main [data-p="market"]')
    expect(page.locator('#main h1')).to_have_text('投資市值')
    assert page.locator('#main [data-p="invest"]').count()==3
    assert page.locator('#main [data-p="gold"],#main [data-p="fx"]').count()==2
    rows=page.locator('#main [data-p="invest"]')
    assert rows.evaluate_all('(ls)=>ls.map(el=>el.dataset.id)')==['tw','us','other']
    assert page.locator('#main .list button.li').evaluate_all('(ls)=>ls.map(el=>el.dataset.id||el.dataset.p)')==['tw','us','fx','gold','other']
    expect(rows.nth(0)).to_contain_text('2 檔')
    expect(rows.nth(1)).to_contain_text('2026-12-08')
    if os.getenv('LEDGER_MARKET_PREVIEW'):
        page.screenshot(path=os.environ['LEDGER_MARKET_PREVIEW'],animations='disabled')
    for market,title,ids in [('tw','台股市值',['a','d']),('us','美股市值',['b']),('other','其他股票市值',['c'])]:
        row='#main [data-p="invest"][data-id="'+market+'"]'
        displayed=page.locator(row+' .r').inner_text().replace('$','').strip()
        ui.tap(row);expect(page.locator('#main h1')).to_have_text(title)
        expect(page.locator('#main .huge')).to_have_text(displayed)
        group=page.locator('#main [data-act="pf-tog"]')
        if not page.locator('#main .hdList').count():group.tap()
        assert page.locator('#main [data-hid]').evaluate_all('(ls)=>ls.map(el=>el.dataset.hid)')==ids
        ui.tap('#main [data-hid="'+ids[-1]+'"]')
        expect(page.locator('#sheet')).to_be_visible()
        expected=page.evaluate("(id)=>S.settings.hold.find(h=>h.id===id).code",ids[-1])
        expect(page.locator('#sheet h2')).to_contain_text(expected)
        ui.close();ui.tap('#main [data-act="back"]')
        expect(page.locator('#main h1')).to_have_text('投資市值')
    assert page.evaluate("JSON.stringify(S.settings.hold)")==before
    page.evaluate("""()=>{S.settings.hold=S.settings.hold.filter(h=>holdingMarket(h)==='tw');render(true)}""")
    expect(page.locator('#main [data-p="invest"][data-id="us"]')).to_contain_text('尚未加入持股')
    ui.tap('#main [data-p="invest"][data-id="us"]')
    expect(page.locator('#main h1')).to_have_text('美股市值')
    expect(page.locator('#main .empty')).to_contain_text('尚未加入持股')
    page.set_viewport_size({'width':320,'height':700})
    assert page.evaluate('document.documentElement.scrollWidth===innerWidth')
    assert not errors,errors
    print('PASS: 台股／美股分列、分類市值加總、各市場所屬持股、原索引編輯、空市況、窄版')
