"""Verify notification dismissal and fault visibility in an isolated ledger."""
import os
from pathlib import Path

from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright


def test_ignore(page):
    a = Ledger(page)
    page.goto(URL)
    page.wait_for_function("S.ready")
    page.evaluate(FIXTURE)
    page.evaluate("""async ()=>{
      const today=TODAY(), due=Math.min(28,Math.max(2,+today.slice(8)));
      const add=(id,name,stmt,bill)=>{const card={id,name,grp:'信用卡',cur:'TWD',init:0,stmt,due};
        S.accts.push(card);
        const r={...S.byId.get('單筆'),id:'bill-'+id,a:id,dt:cardCycle(card).last,n:'範例',m:-bill};
        S.recs.push(r);S.byId.set(r.id,r)};
      add('card-one','測試信用卡一',1,1280);add('card-two','第二張範例信用卡',1,1700);
      S.settings.sample=1;await saveKV('accts');await DB.putRecs(S.recs);await saveKV('settings');
      recompute();render();
    }""")
    page.evaluate("window.__ARTIFACT__=false; Cloud.state='ok';Cloud.online=true;Cloud.user=null")
    modal='#sheet.notif-sheet'
    a.tap('#main [data-act="notif"]')
    def tab(k): a.tap(modal+f' [data-k="{k}"][data-act="notif-filter"]')
    card=modal+' [data-notif-section="card"]'
    debt=modal+' [data-notif-section="debt"]'
    tab('card')
    expect(a.q(card+' .notif-count')).to_have_text('2')
    controls = page.evaluate("""()=>{
      const controls=[...document.querySelectorAll('[data-notif-section="card"] .notif-actions button')];
      return controls.map(b=>[b.getBoundingClientRect().height,b.getBoundingClientRect().right,innerWidth]);
    }""")
    assert all(h>=44 and r<=w for h,r,w in controls), controls
    out=os.getenv('LEDGER_NOTIFY_PREVIEWS')
    if out:
        Path(out).mkdir(parents=True,exist_ok=True)
        page.screenshot(path=str(Path(out)/'credit-card-ignore.png'),animations='disabled')
    push_before=page.evaluate("notifyItems().filter(x=>x.id.includes('card-one')).map(x=>x.id)")
    assert push_before, 'expected a card-one push entry before ignore'
    a.q(card).get_by_role('button',name='忽略本期 測試信用卡一').tap()
    expect(a.q(card+' .notif-count')).to_have_text('1')
    assert page.evaluate("""()=>cardCycle(D.acct.get('card-one')).remain===1280&&
      !notifyItems().some(x=>x.id.includes('card-one'))&&
      !reminderIgnored('card',cardReminderKey(D.acct.get('card-one'),{last:shiftYM(TODAY().slice(0,7),1)+'-01'}))&&
      !cardBillNotes(true).join('').includes('測試信用卡一')""")
    tab('debt')
    if out:
        page.screenshot(path=str(Path(out)/'debt-ignore.png'),animations='disabled')
    a.q(debt).get_by_role('button',name='忽略 測試對象').tap()
    expect(a.q(debt+' .notif-count')).to_have_text('0')
    assert page.evaluate("debtSummary()[0].v===100&&!debtStopped(debtSummary()[0])")
    # Reload from IndexedDB, not the original in-memory state.
    page.reload()
    page.wait_for_function("S.ready")
    page.evaluate("window.__ARTIFACT__=false;Cloud.state='ok';Cloud.online=true;Cloud.user=null")
    a.tap('#main [data-act="notif"]')
    tab('card')
    expect(a.q(card+' .notif-count')).to_have_text('1')
    a.tap(card+' summary')
    a.q(card).get_by_role('button',name='恢復提醒 測試信用卡一').tap()
    expect(a.q(card+' .notif-count')).to_have_text('2')
    assert page.evaluate("notifyItems().some(x=>x.id.includes('card-one'))")
    tab('debt')
    expect(a.q(debt+' .notif-count')).to_have_text('0')
    a.tap(debt+' summary')
    a.q(debt).get_by_role('button',name='恢復提醒 測試對象').tap()
    expect(a.q(debt+' .notif-count')).to_have_text('1')
    tab('sync')
    issues=modal+' [data-inbox-issues]'
    expect(a.q(issues)).to_be_hidden()
    page.evaluate("""()=>{
      const doc={metadata:{hasPendingWrites:false},id:'test-invalid',data:()=>({kind:'exp',amt:0,_ledgerInbox:{state:'invalid'}})};
      Cloud.observeInbox({metadata:{fromCache:false},docs:[doc]});
    }""")
    expect(a.q(issues)).to_be_hidden()
    page.evaluate("Cloud.inboxReadDenied=true;refreshInboxUI()")
    expect(a.q(issues)).to_contain_text('收件匣權限不足')
    page.evaluate("Cloud.observeInbox({metadata:{fromCache:false},docs:[]})")
    expect(a.q(issues)).to_be_hidden()
    page.evaluate("Cloud.state='error';Cloud.err='測試連線失敗';refreshInboxUI()")
    expect(a.q(issues)).to_contain_text('測試連線失敗')
    page.set_viewport_size({'width':320,'height':700})
    tab('card')
    assert page.evaluate("""()=>[...document.querySelectorAll('[data-notif-section="card"] .note')].every(b=>b.scrollWidth<=b.clientWidth)""")


if __name__=='__main__':
    with sync_playwright() as p:
        engine=os.environ.get('LEDGER_BROWSER','chromium')
        opts={'executable_path':os.environ['LEDGER_CHROMIUM'],'args':['--no-sandbox']} if engine=='chromium' and os.getenv('LEDGER_CHROMIUM') else {}
        b=getattr(p,engine).launch(**opts)
        c=b.new_context(viewport={'width':402,'height':812},has_touch=True,is_mobile=True,device_scale_factor=3,service_workers='block',locale='zh-TW')
        c.add_init_script("window.__ARTIFACT__=true; Date.now=()=>new Date('2026-12-15T12:00:00+08:00').getTime()")
        c.route('**/*',lambda r:r.fulfill(body=SOURCE,content_type='text/html') if r.request.url==URL else r.abort())
        page=c.new_page()
        page.clock.set_fixed_time(__import__('datetime').datetime(2026, 12, 15, 4, tzinfo=__import__('datetime').timezone.utc))
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        test_ignore(page)
        assert not errors,errors
        print(engine,'PASS: card/debt ignore, storage reload, restore, next-cycle key, push filtering, sync faults, narrow width')
        b.close()
