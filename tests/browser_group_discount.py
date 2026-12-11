"""Verify a grouped purchase discount through the synthetic mobile UI."""
import os
from browser_ux import FIXTURE, SOURCE, URL, expect, sync_playwright

with sync_playwright() as p:
    engine = os.getenv('LEDGER_BROWSER', 'chromium')
    opts = {'executable_path': os.environ['LEDGER_CHROMIUM'], 'args': ['--no-sandbox']} if engine == 'chromium' and os.getenv('LEDGER_CHROMIUM') else {}
    browser = getattr(p, engine).launch(**opts)
    ctx = browser.new_context(viewport={'width':402,'height':812}, has_touch=True, timezone_id='Asia/Taipei', locale='zh-TW', service_workers='block')
    ctx.add_init_script('window.__ARTIFACT__=true')
    ctx.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
    page=ctx.new_page(); errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto(URL);page.wait_for_function('S.ready');page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      function row(id,t,m,sh,g,n,o,a='a'){return {id,t,m,sh,g,n,o,a,dt:TODAY(),tm:'17:46',c:t==='折扣'?'折扣':'飲食',s:t==='折扣'?'折扣':'食材'};}
      S.recs=[row('groceries','支出',-841,'測試外送','order','商品',1),row('service','支出',-103,'測試外送','order','外送及服務費',2),row('discount','折扣',104,'','','測試外送 折扣',3),row('other','折扣',12,'','','另一家折扣',4)];
      S.byId=new Map(S.recs.map(x=>[x.id,x]));recompute();render(true);
      window.startBal=acctBal(D.acct.get('a'));
    }""")
    group=page.locator('#main [data-g]').filter(has_text='測試外送')
    expect(group).to_contain_text('$944')
    group.click()
    expect(page.get_by_role('button',name='合併既有折扣 $104')).to_be_visible()
    page.get_by_role('button',name='合併既有折扣 $104').click()
    page.get_by_role('button',name='取消',exact=True).click()
    assert page.evaluate("S.byId.get('discount').g===''")
    page.get_by_role('button',name='合併既有折扣 $104').click()
    page.get_by_role('button',name='合併折扣',exact=True).click()
    expect(page.locator('#sheet .summary-total')).to_contain_text('$840')
    expect(page.locator('#sheet .summary-items')).to_contain_text('−$104')
    expect(page.locator('#sheet .summary-items')).to_contain_text('$841')
    expect(page.locator('#sheet .summary-items')).to_contain_text('$103')
    assert page.evaluate("S.byId.get('discount').g==='order' && acctBal(D.acct.get('a'))===startBal && !S.byId.get('other').g")
    page.locator('#sheet .summary-items [data-id="discount"]').click()
    expect(page.locator('#f-amt')).to_have_value('104')
    page.locator('#f-amt').fill('945')
    page.get_by_role('button',name='儲存',exact=True).click()
    expect(page.get_by_text('折扣不可超過支出金額',exact=True)).to_be_visible()
    page.locator('#f-amt').fill('104')
    page.get_by_role('button',name='儲存',exact=True).click()
    expect(page.locator('#sheet .summary-total')).to_contain_text('$840')
    assert page.evaluate("S.byId.get('discount').t==='折扣'&&S.byId.get('discount').m===104&&S.byId.get('groceries').m===-841&&acctBal(D.acct.get('a'))===startBal")
    page.get_by_role('button',name='編輯',exact=True).click()
    page.get_by_role('button',name='新增折扣').click()
    page.locator('#f-amt').fill('5')
    page.get_by_role('button',name='儲存',exact=True).click()
    expect(page.locator('#main [data-g]').filter(has_text='測試外送')).to_contain_text('$835')
    assert page.evaluate("D.live.filter(x=>x.g==='order'&&x.t==='折扣').reduce((v,x)=>v+x.m,0)===109")
    assert not errors,errors
    print('PASS: original prices, one grouped net total, cancel, attachment, discount edit and new discount')
