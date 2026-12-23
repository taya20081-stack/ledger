"""Isolated notification-center journeys; no network or production data."""
import os
from pathlib import Path

from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright


def test_sections(page):
    a = Ledger(page)
    page.goto(URL)
    page.wait_for_function("S.ready")
    page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      const today=TODAY(), card={id:'card-demo',name:'示範信用卡',grp:'信用卡',cur:'TWD',init:0,stmt:1,due:18};
      S.accts.push(card);
      const bill={...S.byId.get('單筆'),id:'bill-demo',a:card.id,dt:cardCycle(card).last,n:'範例刷卡',m:-1280};
      S.recs.push(bill);S.byId.set(bill.id,bill);
      const day=addDays(today,4);
      S.rules.push(
        {id:'ex-demo',name:'範例固定扣款',fq:'M',iv:1,start:day,done:0,on:1,fs:{...blankForm('exp'),a:'a',amt:'680'}},
        {id:'tr-demo',name:'範例帳戶轉帳',fq:'M',iv:1,start:day,done:0,on:1,fs:{...blankForm('tr'),a:'a',a2:'b',amt:'300'}});
      S.settings.pend=[{id:'pend-demo',label:'尾款',due:day,fs:{...blankForm('exp'),a:'a',n:'測試待入帳明細',amt:'245'}}];
      S.settings.sample=0;S.settings.lastBackup=0;recompute();render();
    }""")
    open_button = '#main [data-act="notif"]'
    modal = '#sheet.notif-sheet'
    tab = modal + ' [data-act="notif-filter"]'
    section = modal + ' [data-notif-section]'
    a.tap(open_button)
    expect(a.q(tab)).to_have_text(['同步','信用卡帳單','借還款追蹤','即將到來'])
    # v5.0.69 起：預設開啟第一個有未讀的分頁（測試資料為「同步」）
    expect(a.q(tab+'[aria-pressed="true"]')).to_have_text('同步')
    expect(a.q(section+':visible')).to_have_count(1)
    assert page.evaluate("""()=>{
      const bs=[...document.querySelectorAll('.notif-filters button')];
      const boxes=bs.map(b=>b.getBoundingClientRect());
      return boxes.every(b=>b.height>=44&&b.right<=innerWidth)&&new Set(boxes.map(b=>b.top)).size===1;
    }""")
    for key, expected in [('sync','尚未備份'),('card','示範信用卡'),('debt','測試對象'),('up','範例固定扣款')]:
        a.tap(tab+f'[data-k="{key}"]')
        expect(a.q(section+':visible')).to_have_count(1)
        expect(a.q(section+f'[data-notif-section="{key}"]')).to_contain_text(expected)
    expect(a.q(section+'[data-notif-section="up"]')).to_contain_text('測試待入帳明細')
    expect(a.q(section+'[data-notif-section="up"] .transfer-tone')).to_have_text('$300')
    expect(a.q(section+'[data-notif-section="up"] .notif-count')).to_have_text('3')
    preview=os.environ.get('LEDGER_NOTIFY_PREVIEWS')
    if preview:
        out=Path(preview);out.mkdir(parents=True,exist_ok=True)
        for key in ('card','debt','up','sync'):
            a.tap(tab+f'[data-k="{key}"]')
            page.screenshot(path=str(out/f'notifications-{key}.png'),animations='disabled')
    a.tap(tab+'[data-k="debt"]')
    a.tap(modal+' [data-act="notif-detail"][data-p="debt"]')
    expect(a.q('#main h1')).to_have_text('測試對象')
    a.tap('#main [data-act="back"]')
    expect(a.q(tab+'[aria-pressed="true"]')).to_have_text('借還款追蹤')
    a.tap(tab+'[data-k="up"]')
    a.tap(modal+' [data-act="notif-detail"][data-p="rules"]')
    expect(a.q('#main h1')).to_have_text('週期與分期')
    a.tap('#main [data-act="back"]')
    expect(a.q(tab+'[aria-pressed="true"]')).to_have_text('即將到來')
    a.tap(tab+'[data-k="card"]')
    a.tap(modal+' [data-act="pay-card"]')
    expect(a.q('#sheet.ed')).to_be_visible()
    assert page.evaluate("EF.kind==='tr'&&EF.a2==='card-demo'")
    page.wait_for_timeout(180)  # Let the existing transfer amount autofocus finish.
    a.dismiss_calculator()
    a.close()
    a.tap(open_button)
    expect(a.q(tab+'[aria-pressed="true"]')).to_have_text('即將到來')
    page.set_viewport_size({'width':320,'height':700})
    assert page.evaluate("""()=>[...document.querySelectorAll('.notif-filters button')].every(b=>{
      const r=b.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&b.scrollWidth<=b.clientWidth
    })""")
    a.close()
    page.evaluate("""()=>{S.recs=[];S.byId.clear();S.rules=[];S.settings.pend=[];recompute();render()}""")
    a.tap(open_button)
    for k,msg in [('card','沒有待繳信用卡帳單'),('debt','沒有尚未結清的借還款'),('up','沒有待入帳或未來 30 天的排程')]:
        a.tap(tab+f'[data-k="{k}"]')
        expect(a.q(section+':visible')).to_have_count(1)
        expect(a.q(section+':visible')).to_contain_text(msg)


if __name__ == '__main__':
    with sync_playwright() as p:
        engine=os.environ.get('LEDGER_BROWSER','chromium')
        opts={'executable_path':os.environ['LEDGER_CHROMIUM'],'args':['--no-sandbox']} if engine=='chromium' and os.getenv('LEDGER_CHROMIUM') else {}
        b=getattr(p,engine).launch(**opts)
        c=b.new_context(viewport={'width':402,'height':812},has_touch=True,is_mobile=True,device_scale_factor=3,service_workers='block',locale='zh-TW')
        c.add_init_script('window.__ARTIFACT__=true')
        c.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
        page=c.new_page()
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        test_sections(page)
        assert not errors,errors
        b.close()
        print(engine,'PASS: filters, one-line chips, independent sections, callbacks, empty states, narrow width')
