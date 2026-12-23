"""Run the ledger's browser journeys against an isolated, synthetic ledger.

Install Playwright and its browser, then run python tests/browser_ux.py.
Set LEDGER_BROWSER=webkit to use WebKit or LEDGER_CHROMIUM to use an existing binary.
"""
import os
import re
import traceback
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = 'http://127.0.0.1:8171/'
SOURCE = re.sub(r'env\(safe-area-inset-bottom[^)]*\)', '34px', (ROOT / 'index.html').read_text())
FIXTURE = """()=>{
  const row=(id,t,m,extra={})=>({id,t,m,a:'a',dt:TODAY(),tm:'08:00',
    c:t==='收入'?S.cats.inc[0].n:S.cats.exp[0].n,n:'測試'+id,...extra});
  S.accts=[
    {id:'a',name:'測試現金',grp:'現金',cur:'TWD',init:3000},
    {id:'b',name:'測試銀行',grp:'銀行',cur:'TWD',init:5000},
    {id:'c',name:'測試外幣',grp:'銀行',cur:'USD',init:20}
  ];
  S.recs=[
    row('單筆','支出',-123,{sh:'測試商家',p:'測試專案'}),
    row('另一筆','收入',200),
    row('分項甲','支出',-30,{g:'test-group'}),
    row('分項乙','支出',-40,{g:'test-group'}),
    row('借出','應收款項',-100,{w:'測試對象'}),
    row('海外','支出',-10,{sh:'測試海外商家',n:'海外交易手續費'})
  ];
  S.byId=new Map(S.recs.map(r=>[r.id,r]));
  S.rules=[{id:'plan',name:'測試分期',fq:'I',total:100,n:2,rate:0,start:TODAY(),a:'a'},
    {id:'cycle',name:'測試週期',fq:'M',iv:1,start:TODAY(),done:0,on:0,fs:blankForm('exp')}];
  S.settings.hold=[{id:'h',code:'9999',name:'測試股票',pf:'測試組合',sh:1,px:10}];
  S.settings.goals=[{id:'g',name:'測試目標',target:100,saved:0}];
  Object.assign(S.stat,{kind:'exp',mode:'M',anchor:TODAY(),dim:'cat',tab:'cat',drill:null});
  Cloud.user=null;
  recompute();render();
}"""


class Ledger:
    def __init__(self, page):
        self.page = page
        self.q = page.locator
        self.completed = []

    def mark(self, label):
        assert self.page.evaluate("document.documentElement.scrollWidth <= innerWidth"), label
        self.completed.append(label)

    def visible(self, selector):
        expect(self.q(selector).first).to_be_visible(timeout=2500)

    def tap(self, selector):
        self.q(selector).first.tap(timeout=2500)

    def hold(self, target, result):
        control = self.q(target).first
        control.scroll_into_view_if_needed()
        spot = control.bounding_box()
        assert spot
        x, y = spot['x'] + spot['width']/2, spot['y'] + spot['height']/2
        if self.page.context.browser.browser_type.name == 'chromium':
            cdp = self.page.context.new_cdp_session(self.page)
            cdp.send('Input.dispatchTouchEvent', {'type':'touchStart', 'touchPoints':[{'x':x,'y':y}]})
            self.visible(result)
            cdp.send('Input.dispatchTouchEvent', {'type':'touchEnd', 'touchPoints':[]})
            cdp.detach()
        else:
            self.page.mouse.move(x,y)
            self.page.mouse.down()
            self.visible(result)
            self.page.mouse.up()
        self.visible(result)

    def action(self, name, **data):
        """Use the rendered control where available, including for gestures in the desktop engine."""
        selector = f'[data-act="{name}"]' + ''.join(f'[data-{key}="{value}"]' for key, value in data.items())
        control = self.q(selector).first
        if control.is_visible():
            control.tap(timeout=2500)
            return
        self.page.evaluate("([name,data])=>{ACT[name]({dataset:data})}", [name, data])

    def open_add(self):
        # 中間按鈕：不在記錄頁先回記錄，已在記錄頁再點才開新增。
        if self.page.evaluate("S.view!=='home'||S.stack.length"):
            self.tap('.tab.add')
        self.tap('.tab.add')

    def view(self, name, record_id=''):
        if name == 'home':
            if self.page.evaluate("S.view!=='home'||S.stack.length"):
                self.tap('.tab.add')
        elif name in ('accts', 'proj', 'stats', 'more'):
            self.tap(f'.tab[data-v="{name}"]')
        else:
            self.action('push', p=name, **({'id':record_id} if record_id else {}))
        self.visible('#main h1')

    def modal(self, name, text, **data):
        self.action(name, **data)
        expect(self.q('#sheet')).to_have_attribute('aria-label', re.compile(text), timeout=2500)

    def open_legend(self):
        """明細預設摺疊；需要點圖例列時先展開。"""
        if not self.q('.lgdet[open]').count():
            self.tap('.lgdet > summary')
        expect(self.q('.lgdet[open] .legend').first).to_be_visible(timeout=2500)

    def close(self):
        self.tap('#sheet button[data-act="close-sheet"]:visible')
        expect(self.q('#sheet')).to_have_count(0, timeout=2500)

    def cancel(self, selector):
        self.visible(selector)
        self.tap(selector)
        expect(self.q('#sheet')).to_have_count(0, timeout=2500)

    def editor(self, kind='exp'):
        self.open_add()
        if kind!='exp':
            self.tap(f'#sheet [data-act="ef-kind"][data-k="{kind}"]')
        self.visible('#sheet.ed')
        if kind in ('exp','inc'):
            self.tap('#sheet [data-act="ef-cat"]')
            if self.q('#sheet [data-act="ef-sub"]').count():
                self.tap('#sheet [data-act="ef-sub"]')
        self.mark(f'表單：{kind}')

    def dismiss_calculator(self):
        if self.q('#calc').is_visible():
            self.page.keyboard.press('Escape')
            expect(self.q('#calc')).to_be_hidden(timeout=2500)


def records(a):
    for kind in ('exp','inc','tr','debt','sys'):
        a.editor(kind)
        if kind in ('exp','inc'):
            a.visible('#calc')
        a.dismiss_calculator()
        a.tap('#sheet [data-act="tw-open"]')
        a.tap('#tw [data-tw="type"]')
        a.q('#tw-in').fill('0945')
        a.tap('#tw [data-tw="ok"]')
        expect(a.q('#sheet [data-act="tw-open"]')).to_have_attribute('aria-label','時間 09:45')
        a.close()
    a.view('home')
    a.editor()
    a.dismiss_calculator()
    a.tap('#f-amt')
    a.visible('#calc')
    a.tap('#calc [data-ck="8"]')
    a.page.keyboard.press('Escape')
    a.visible('#sheet.ed')
    expect(a.q('#f-amt')).to_have_value('8')
    a.mark('計算機')
    a.tap('[data-act="tw-open"]')
    a.visible('#tw .twp')
    a.page.keyboard.press('Escape')
    expect(a.q('#tw')).to_have_count(0)
    expect(a.q('[data-act="tw-open"]')).to_be_focused()
    a.mark('時間滾輪')
    a.tap('#f-mode-open')
    a.visible('#ef-schedule[open]')
    a.tap('#ef-schedule [data-act="ef-mode"][data-k="rep"]')
    a.visible('#ef-schedule #f-rep')
    a.tap('#ef-schedule [data-act="ef-mode"][data-k="inst"]')
    a.visible('#ef-schedule #f-ik')
    a.tap('#ef-schedule [data-act="ef-schedule-cancel"]')
    a.visible('#sheet.ed')
    a.mark('週期、分期設定')
    a.q('#f-n').fill('測試相機草稿')
    a.page.evaluate("""()=>{
      window.__ARTIFACT__=false;
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{
        value:async()=>{throw new DOMException('測試權限取消','NotAllowedError')}
      });
    }""")
    a.tap('[data-act="cam-open"]')
    a.visible('#sheet.camsheet')
    a.tap('[data-act="cam-close"]')
    expect(a.q('#f-n')).to_have_value('測試相機草稿')
    a.mark('相機取消返回草稿')
    a.page.evaluate('window.__ARTIFACT__=true')
    a.dismiss_calculator()
    a.close()
    a.modal('edit-rec','編輯記錄',id='單筆')
    a.close()
    a.tap('#main [data-act="grp-toggle"]')
    expect(a.q('#sheet')).to_have_attribute('aria-label','多類別')
    a.tap('[data-act="summary-action"][data-op="delete"]')
    a.tap('#cf-no')
    expect(a.q('#sheet')).to_have_attribute('aria-label','多類別')
    a.close()
    a.mark('多類別摘要、刪除取消')
    expect(a.q('.home-recon .chip')).to_have_count(0)
    a.mark('首頁明細無快篩')
    summary=a.q('.home-recon-head > .num')
    expect(a.q('#day-pick')).to_be_visible()
    expect(a.q('#day-pick')).to_have_attribute('value', a.page.evaluate('TODAY()'))
    expect(summary).not_to_contain_text(a.page.evaluate("TODAY().slice(5).replace('-', '/')"))
    expect(summary).to_contain_text(re.compile(r'支 \$[\d,]+ ／ 收 \$200'))
    expect(a.q('.home-recon [data-id="單筆"] .home-scan-amount')).to_have_text('-$123')
    expect(a.q('.home-recon [data-id="另一筆"] .home-scan-amount')).to_have_text('+$200')
    expect(a.q('.home-recon [data-g*="test-group"] .home-scan-amount')).to_have_text('-$70')
    a.mark('首頁保留上方日期，摘要只標支與收，單筆與合併列顯示正負號')
    a.modal('notif','通知')
    a.close()
    a.mark('通知')


def search(a):
    a.view('search')
    a.q('#sq').fill('測試單筆')
    a.visible('#sresWrap [data-id="單筆"]')
    a.tap('[data-act="sel-mode"]')
    a.tap('#sresWrap [data-id="單筆"]')
    a.modal('replace-open','批次取代')
    a.close()
    a.modal('batch-cat','批次改分類')
    a.close()
    a.modal('batch-acct','批次改帳戶')
    a.q('#ba-a').select_option('b')
    a.tap('#ba-ok')
    expect(a.q('#sheet')).to_have_count(0)
    a.page.wait_for_function("S.byId.get('單筆').a==='b'")
    for name, selector in [('batch-proj','#at-no'),('batch-del','#cf-no')]:
        a.action(name)
        a.cancel(selector)
    assert a.page.evaluate("!S.byId.get('單筆').x")
    a.mark('搜尋、批次取代／分類／帳戶／專案／刪除取消')
    a.view('stats')
    a.q('#st-dim').select_option('shop')
    a.tap('[data-act="stat-kind"][data-k="inc"]')
    a.open_legend()
    a.tap('[data-act="stat-drill"][data-v="無商家"]')
    expect(a.q('#main h1')).to_have_text('無商家')
    a.open_legend()
    a.tap('[data-act="stat-sub"]')
    a.close()
    a.tap('#main [data-act="back"]')
    a.mark('統計篩選及下鑽')


def management(a):
    a.view('accts')
    a.modal('acct-new','新增帳戶')
    a.close()
    a.view('acct','a')
    a.modal('acct-edit','編輯帳戶',id='a')
    a.close()
    a.action('adjust',id='a')
    a.cancel('#at-no')
    a.view('accts')
    a.modal('acct-sort','帳戶排序')
    a.tap('[data-act="acct-sort-tab"][data-k="accounts"]')
    a.tap('[data-act="acct-sort-move"]:enabled')
    a.tap('#sheet button[data-act="close-sheet"]:text-is("完成")')
    a.mark('帳戶管理、調額、排序')
    a.view('cats')
    for name,data in [('cat-add',{}),('cat-ren',{'i':'0'}),('cat-sub-add',{'i':'0'})]:
        a.action(name,**data)
        a.cancel('#at-no')
    a.action('cat-sub-ren',i='0',j='0')
    a.tap('[data-act="se-pick"]')
    a.close()
    a.action('sub-sort',i='0')
    a.tap('[data-act="srt-mv"]:enabled')
    a.tap('[data-act="srt-done"]')
    a.mark('分類、新增、改名、子類別排序')
    a.view('project','測試專案')
    a.action('proj-rename',id='測試專案')
    expect(a.q('#sheet h2')).to_have_text('重新命名專案')
    expect(a.q('#at-hint')).to_have_text('輸入已有的名稱會合併專案')
    expect(a.q('#at-in')).to_have_attribute('aria-describedby','at-hint')
    assert a.q('#at-hint').evaluate("""el=>{const r=document.createRange();r.selectNodeContents(el);return r.getClientRects().length===1&&el.getBoundingClientRect().top>=document.querySelector("#at-in").getBoundingClientRect().bottom}""")
    a.cancel('#at-no')
    a.view('rules')
    a.modal('inst-new','新增分期付款')
    a.close()
    for name,record_id in [('rule-del','cycle'),('inst-del','plan')]:
        a.action(name,id=record_id)
        a.cancel('#cf-no')
    a.mark('專案、週期與分期管理')
    a.view('goals')
    a.action('gl-save',i='0')
    a.cancel('#at-no')
    a.action('gl-del',i='0')
    a.cancel('#cf-no')
    a.view('invest')
    a.modal('hd-edit','測試股票',i='0')
    a.close()
    a.modal('hd-edit','測試股票',i='0')
    a.tap('[data-act="hd-del"]')
    a.cancel('#cf-no')
    a.mark('持股與存錢目標')
    a.view('goals')
    a.q('#gl-name').fill('測試草稿目標')
    a.q('#gl-target').fill('125')
    a.page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(a.q('#gl-name')).to_have_value('測試草稿目標')
    a.dismiss_calculator()
    a.tap('#gl-form [type="submit"]')
    expect(a.q('#gl-name')).to_have_value('')
    a.page.wait_for_function("S.settings.goals.some(goal=>goal.name==='測試草稿目標')")
    a.view('recon','a')
    date=a.page.evaluate('TODAY()')
    statement=f'{date} 測試商家 123'
    a.q('#rc-in').fill(statement)
    a.page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(a.q('#rc-in')).to_have_value(statement)
    a.tap('[data-act="rc-run"]')
    a.visible('[data-act="rc-clear"]')
    a.tap('[data-act="rc-clear"]')
    expect(a.q('#rc-in')).to_have_value('')
    a.mark('背景更新保留目標與對帳草稿')
    a.view('settings')
    a.action('wipe')
    a.cancel('#cf-no')
    a.action('os-shop-settings')
    a.cancel('#at-no')
    a.action('cloud-cfg-clear')
    a.cancel('#cf-no')
    a.page.evaluate("Object.assign(Cloud,{user:{email:'test@example.test'},state:'ok'})")
    a.view('cloud')
    a.action('cloud-out')
    a.cancel('#cf-no')
    a.modal('acct-delete','刪除帳號')
    a.tap('[data-act="acct-delete-go"]')
    a.cancel('#sheet #sb .btns [data-act="close-sheet"]')
    a.page.evaluate('Cloud.user=null')
    a.mark('設定、雲端與刪除帳號取消')


def imports(a):
    a.view('backup')
    with a.page.expect_file_chooser() as chosen:
        a.tap('[data-act="import-moze"][data-m="append"]')
    chosen.value.set_files({'name':'demo.csv','mimeType':'text/csv','buffer':b''})
    expect(a.q('#toast')).to_contain_text(re.compile('匯入|失敗'),timeout=2500)
    expect(a.q('#sheet')).to_have_count(0)
    a.view('backup')
    with a.page.expect_download() as download:
        a.tap('[data-act="export-json"]')
    assert download.value.suggested_filename.endswith('.json')
    a.mark('CSV 匯入、備份匯出')
    a.modal('inv-scan','掃描電子發票')
    with a.page.expect_file_chooser() as chosen:
        a.tap('[data-act="inv-photo"]')
    chosen.value.element.dispatch_event('cancel')
    a.visible('#sheet')
    a.close()
    a.page.evaluate("ocrReceipt=async()=>({text:'測試鮮奶 65\\n測試麵包 30',conf:90})")
    with a.page.expect_file_chooser() as chosen:
        a.action('rc-open')
    chosen.value.set_files({'name':'demo.png','mimeType':'image/png','buffer':b'fixture'})
    expect(a.q('#sheet')).to_have_attribute('aria-label','明細表',timeout=3000)
    a.tap('[data-act="rc-text-open"]')
    a.visible('#rc-text')
    a.q('#rc-text').fill('測試品項 35')
    a.tap('[data-act="rc-parse"]')
    a.visible('[data-act="inv-save"]')
    a.tap('#sheet [data-act="tw-open"]')
    a.tap('#tw [data-tw="type"]')
    a.q('#tw-in').fill('1430')
    a.tap('#tw [data-tw="ok"]')
    expect(a.q('#sheet [data-act="tw-open"]')).to_have_attribute('aria-label','時間 14:30')
    a.close()
    a.mark('發票掃描、圖片選擇、OCR 轉場與文字明細')



def navigation_and_budget(a):
    a.view('more')
    a.view('search')
    def swipe(start_x, end_x, end_y):
        a.page.evaluate("""([startX,endX,endY])=>{
          const target=document.elementFromPoint(startX,180);
          const touch=(x,y)=>({identifier:1,target,clientX:x,clientY:y});
          const emit=(type,touches,changedTouches)=>{
            const event=new Event(type,{bubbles:true,cancelable:true});
            Object.defineProperties(event,{touches:{value:touches},changedTouches:{value:changedTouches}});
            target.dispatchEvent(event);
          };
          const first=touch(startX,180), middle=touch((startX+endX)/2,(180+endY)/2);
          emit('touchstart',[first],[first]);
          emit('touchmove',[middle],[middle]);
          emit('touchend',[],[touch(endX,endY)]);
        }""",[start_x,end_x,end_y])
    swipe(90,240,180)
    expect(a.q('#main h1')).to_have_text('搜尋')
    swipe(8,45,290)
    expect(a.q('#main h1')).to_have_text('搜尋')
    a.modal('acct-new','新增帳戶')
    swipe(8,160,180)
    a.visible('#sheet')
    a.close()
    swipe(8,160,180)
    expect(a.q('#main h1')).to_have_text('設定')
    swipe(8,160,180)
    expect(a.q('#main h1')).to_have_text('設定')
    a.mark('左緣手勢、短滑、垂直滑和表單保護')
    a.view('budget')
    labels = a.q('#main [data-bc]').first.locator('..').locator('.hint')
    expect(labels).to_have_count(2)
    expect(labels.nth(0)).to_contain_text('本月')
    expect(labels.nth(1)).to_contain_text('近 6 月均')
    assert labels.nth(1).bounding_box()['y'] > labels.nth(0).bounding_box()['y']
    a.mark('預算分類兩行')


def dates(a):
    def calendar(field):
        if field == "#day-pick":
            a.hold(field, "#date-picker")
        else:
            a.tap(field)
        a.visible('#date-picker [role="dialog"]')
        expect(a.q('#date-picker .cal-wd span')).to_have_count(7)
        expect(a.q('#date-picker .cal-grid .cd')).to_have_count(42)
        assert not a.q('#date-picker .cal-grid .hp,#date-picker .cal-grid .hn').count()
    a.view('home')
    expect(a.q('.dpick')).to_have_count(0)
    a.page.evaluate('setDay(addDays(TODAY(),-10))')
    selected = a.q('#day-pick').get_attribute('value')
    calendar('#day-pick')
    expect(a.q('#date-picker .cal-grid .cd.on')).to_have_attribute('data-pick-date', selected)
    old_month=a.q('#date-picker [data-month-title]').inner_text()
    a.tap('#date-picker [data-month="-1"]')
    expect(a.q('#date-picker [data-month-title]')).not_to_have_text(old_month)
    a.page.keyboard.press('Escape')
    expect(a.q('#date-picker')).to_have_count(0)
    expect(a.q('#day-pick')).to_be_focused()
    a.tap('#day-pick')
    expect(a.q('#day-pick')).to_have_attribute('value', a.page.evaluate('TODAY()'))
    expect(a.q('#date-picker')).to_have_count(0)
    a.q('#day-pick').press('Enter')
    a.visible('#date-picker')
    a.tap('#date-picker .date-close')
    a.view('search')
    a.tap('#s-filters summary')  # Dates now sit under the visible filter disclosure.
    calendar('#s-from')
    a.tap('#date-picker .cal-grid .cd.h')
    expect(a.q('#s-from')).not_to_have_value('')
    calendar('#s-from')
    a.tap('#date-picker button[data-pick-date=""]')
    expect(a.q('#s-from')).to_have_value('')
    a.view('stats')
    a.tap('[data-act="stat-mode"][data-k="C"]')
    calendar('#st-to')
    a.tap('#date-picker button[data-pick-date="cancel"]')
    a.view('goals')
    calendar('#gl-due')
    a.tap('#date-picker .cal-grid .cd.h')
    expect(a.q('#gl-due')).not_to_have_value('')
    a.editor('tr')
    today, other = a.page.evaluate('[TODAY(),addDays(TODAY(),-7)]')
    expect(a.q('.transfer-date-row .mbtn.ov .mlb')).to_have_text('日期')
    expect(a.q('#f-dt-x')).to_contain_text('今天')
    calendar('#f-dt')
    if not a.q(f'#date-picker [data-pick-date="{other}"]').count():
        a.tap('#date-picker [data-month="-1"]')
    a.tap(f'#date-picker [data-pick-date="{other}"]')
    expect(a.q('#f-dt')).to_have_value(other)
    expect(a.q('#f-dt-x')).not_to_contain_text('今天')
    calendar('#f-dt')
    a.tap('#date-picker .date-controls button[data-pick-date="cancel"]')
    expect(a.q('#f-dt')).to_have_value(other)
    calendar('#f-dt')
    a.tap(f'#date-picker .date-controls button[data-pick-date="{today}"]')
    expect(a.q('#f-dt-x')).to_contain_text('今天')
    a.visible('#sheet.ed')
    a.close()
    assert not a.q('input[type="date"],input[type="time"]').count()
    a.mark('首頁、搜尋、統計、存錢目標、記帳共用日期選擇器')

def transfer_accounts(a):
    a.editor('tr')
    outgoing = '.transfer-account-field:nth-child(1) button'
    incoming = '.transfer-account-field:nth-child(3) button'
    options = a.q('#account-picker .account-option')

    a.tap(outgoing)
    a.visible('#account-picker[open]')
    options.filter(has_text='測試現金').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#f-a')).to_have_value('a')
    expect(a.q(outgoing)).to_be_focused()

    a.tap(incoming)
    options.filter(has_text='測試外幣').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#f-a2')).to_have_value('c')
    expect(a.q(incoming)).to_contain_text('測試外幣')
    expect(a.q(incoming)).to_be_focused()
    assert not a.q('#f-amt2').evaluate('(el) => el.readOnly')

    a.tap(incoming)
    a.tap('#account-picker [data-act="account-picker-close"]')
    expect(a.q('#f-a2')).to_have_value('c')
    a.tap(incoming)
    options.filter(has_text='測試銀行').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#f-a2')).to_have_value('b')
    assert a.q('#f-amt2').evaluate('(el) => el.readOnly')
    a.visible('#sheet [data-act="ef-save"]')
    a.mark('轉出／轉入帳戶點選一次即套用')
    a.close()


def stats_charts(a):
    a.view('stats')
    category = a.page.evaluate('S.cats.exp[0].n')
    # 明細預設摺疊；展開狀態記在本機，重新整理頁面後沿用
    assert a.page.evaluate("!document.querySelector('.lgdet').open")
    a.open_legend()
    a.view('more'); a.view('stats')
    assert a.page.evaluate("document.querySelector('.lgdet').open")
    a.tap('.lgdet > summary')
    a.view('more'); a.view('stats')
    assert a.page.evaluate("!document.querySelector('.lgdet').open")
    # 標籤規則（邊界值）：>=10% 在環內、5%～<10% 在環外、<5% 完全沒有文字
    rule = a.page.evaluate("""()=>{const segs=[['甲',600],['乙',100],['丙',50],['丁',49],['戊',201]].map(([n,v],i)=>({n,v,col:`var(--c${i})`}));
      const host=document.createElement('div');host.innerHTML=donut(segs,1000,'支出','back');
      const names=c=>[...host.querySelectorAll('svg > text.'+c)].map(t=>t.textContent).join('|');
      return {inside:names('dl'),outside:names('dlo'),leaders:host.querySelectorAll('.dll').length}}""")
    assert '10.0%' in rule['inside'] and '60.0%' in rule['inside'] and '20.1%' in rule['inside'], rule   # 10.0% 剛好在環內（窄扇形放不下名稱時只留百分比）
    assert '甲' in rule['inside'] and '戊' in rule['inside'], rule
    assert '丙' in rule['outside'] and '5.0%' in rule['outside'], rule                           # 5.0% 剛好在環外
    assert '丁' not in rule['inside'] + rule['outside'] and '4.9%' not in rule['outside'], rule  # 4.9% 完全不顯示
    assert '10.0%' not in rule['outside'] and '5.0%' not in rule['inside'] and '丙' not in rule['inside'] and rule['leaders'] == 1, rule
    # 所有文字都在可視範圍內（含環外標籤，不被裁切）；相鄰環外標籤不重疊
    box = a.page.evaluate("""()=>{const segs=[['家居',300],['小朋友支出',250],['3C',220],['國內旅遊',89],['飲食',53],['服裝儀容',50],['醫療',38]].map(([n,v],i)=>({n,v,col:`var(--c${i})`,act:{to:'stat-sub',v:n}}));
      const host=document.createElement('div');host.style.cssText='position:absolute;left:0;top:0;width:300px';host.innerHTML=donut(segs,1000,'支出','back');document.body.appendChild(host);
      const svg=host.querySelector('svg'),vb=svg.viewBox.baseVal,groups={};
      for(const t of svg.querySelectorAll('text.dlo')){const b=t.getBBox(),g=groups[t.dataset.l]||(groups[t.dataset.l]={x0:1e9,y0:1e9,x1:-1e9,y1:-1e9});
        g.x0=Math.min(g.x0,b.x);g.y0=Math.min(g.y0,b.y);g.x1=Math.max(g.x1,b.x+b.width);g.y1=Math.max(g.y1,b.y+b.height)}
      const bs=Object.values(groups);
      const inView=bs.every(g=>g.x0>=vb.x&&g.y0>=vb.y&&g.x1<=vb.x+vb.width&&g.y1<=vb.y+vb.height);
      const overlap=bs.some((g,i)=>bs.some((h,j)=>j>i&&g.x0<h.x1&&h.x0<g.x1&&g.y0<h.y1&&h.y0<g.y1));
      host.remove();return {inView,overlap,n:bs.length}}""")
    assert box['inView'] and not box['overlap'] and box['n'] == 3, box
    segment = a.q('svg.donut-i .dh').first
    expect(segment).to_have_attribute('data-v', category)
    a.q('svg.donut-i').scroll_into_view_if_needed()
    def ring_point():
        return a.page.evaluate("""()=>{const svg=document.querySelector('svg.donut-i'),m=svg.getScreenCTM();
      const ring=svg.querySelector('.dh'),cx=ring.cx.baseVal.value,cy=ring.cy.baseVal.value,r=ring.r.baseVal.value;
      for(let d=0;d<360;d+=3){const t=(d-90)*Math.PI/180,pt=svg.createSVGPoint();pt.x=cx+r*Math.cos(t);pt.y=cy+r*Math.sin(t);const q=pt.matrixTransform(m);
        if(document.elementFromPoint(q.x,q.y)?.classList.contains('dh'))return [q.x,q.y]}}""")
    point = ring_point()
    assert point, '找不到可點擊的扇形'
    a.page.touchscreen.tap(*point)
    expect(a.q('#sheet.stat-detail-sheet h2')).to_have_text(category)
    assert a.page.evaluate("S.stat.drill===null&&S.stat.mode==='M'&&S.stat.kind==='exp'")
    a.close()
    a.open_legend()
    a.tap('.lgdet [data-act="stat-drill"]')
    expect(a.q('#main h1')).to_have_text(category)
    expect(a.q('#main [data-act="back"]:has-text("返回全部")')).to_have_count(0)
    a.visible('#main header [data-act="back"]')
    # 下鑽頁：點小項目扇形開明細，關閉後選中狀態立即消失；可再點同一個扇形
    for _ in range(2):
        a.q('svg.donut-i').scroll_into_view_if_needed()
        a.page.touchscreen.tap(*ring_point())
        a.visible('#sheet')
        a.close()
        assert a.page.evaluate("document.querySelectorAll('.donut-i .dh.on').length")==0
    # 圓心只留名稱與金額，不顯示「返回」字樣
    assert '返回' not in a.page.evaluate("[...document.querySelectorAll('svg.donut-i > text')].map(t=>t.textContent).join('')")
    # 點圓心返回上一層，總覽頁的圓心不可點
    center = a.page.evaluate("(()=>{const r=document.querySelector('svg.donut-i .dc').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()")
    a.page.touchscreen.tap(*center)
    expect(a.q('#main h1')).to_have_text('報表')
    assert a.page.evaluate("S.stat.drill===null&&S.stat.mode==='M'")
    assert a.q('svg.donut-i .dc').count()==0
    # 其他分組的項目頁（如商家）同樣沒有「返回全部」列，仍可用左上箭頭返回
    a.q('#st-dim').select_option('shop')
    a.open_legend()
    a.tap('[data-act="stat-drill"]')
    expect(a.q('#main [data-act="back"]:has-text("返回全部")')).to_have_count(0)
    # 項目頁（商家）的圓心同樣不顯示文字，點圓心可返回
    assert '返回' not in a.page.evaluate("[...document.querySelectorAll('svg.donut-i > text')].map(t=>t.textContent).join('')")
    a.q('svg.donut-i').scroll_into_view_if_needed()
    center2 = a.page.evaluate("(()=>{const r=document.querySelector('svg.donut-i .dc').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()")
    a.page.touchscreen.tap(*center2)
    expect(a.q('#main h1')).to_have_text('報表')
    a.q('#st-dim').select_option('cat')
    a.mark('點圓餅圖扇形進入分類，點圓心返回並保留期間設定')

    def press(chart, ratio, kind):
        return a.page.evaluate("""([sel,ratio,kind])=>{const w=document.querySelectorAll('.mlw')[sel];w.scrollIntoView({block:'center'});
          const r=w.querySelector('svg').getBoundingClientRect();const x=r.left+r.width*ratio,y=r.top+r.height/2;
          w.querySelector('svg').dispatchEvent(new PointerEvent(kind,{bubbles:true,pointerType:'touch',clientX:x,clientY:y}));
          const t=w.querySelector('.mltip');const b=t.getBoundingClientRect();
          return {hidden:getComputedStyle(t).display==='none',text:t.innerText,left:b.left,right:b.right,on:w.classList.contains('on'),i:w.dataset.i}}""", [chart, ratio, kind])
    first = press(0, 0.99, 'pointerdown')
    assert first['on'] and not first['hidden'], first
    assert '支出' in first['text'] and '收入' in first['text'] and '結餘' in first['text'], first
    assert '支出比前一月' in first['text'] and '收入比前一月' in first['text'], first
    moved = press(0, 0.02, 'pointermove')
    assert moved['i'] == '0' and moved['left'] >= 0 and moved['right'] <= 402, moved
    edge = press(0, 0.99, 'pointermove')
    assert edge['right'] <= 402 and edge['left'] >= 0, edge
    released = press(0, 0.5, 'pointerup')
    assert released['hidden'] and not released['on'], released
    worth = press(1, 0.99, 'pointerdown')
    assert '淨資產' in worth['text'] and '今天' in worth['text'] and '比前一月底' in worth['text'] and '前一點' not in worth['text'], worth
    press(1, 0.99, 'pointercancel')
    a.tap('[data-act="stat-mode"][data-k="W"]')
    week = press(0, 0.99, 'pointerdown')
    assert '比前一週' in week['text'], week
    press(0, 0.99, 'pointerup')
    a.tap('[data-act="stat-mode"][data-k="D"]')
    day = press(0, 0.99, 'pointerdown')
    assert '比前一日' in day['text'], day
    press(0, 0.99, 'pointerup')
    first_point = press(0, 0.0, 'pointerdown')
    assert '比前' not in first_point['text'], first_point
    press(0, 0.0, 'pointerup')
    a.mark('按住折線圖顯示收支與淨資產，放開後隱藏')


def distribution_and_periods(a):
    a.page.evaluate("""()=>{
      const sample=S.byId.get('單筆');
      const names=['日常商家','年度服務','測試超市','Seven-Eleven','BookingSample','長名稱的測試店家','便利商店','測試商場','測試市集','小型商家','附加商家'];
      names.forEach((sh,i)=>{
        const r={...sample,id:'chart'+i,n:'測試圖表',sh,dt:TODAY(),m:i===0?-8543210:-((12-i)*13231),o:i};
        S.recs.push(r);S.byId.set(r.id,r);
      });
      recompute();render();
    }""")
    a.view('stats')
    a.q('#st-dim').select_option('shop')
    donut = a.q('svg.spread-donut')
    expect(donut.locator('text[data-l]')).to_have_count(1)
    expect(a.q('.stat-small-items')).to_contain_text('Seven-Eleven')
    expect(a.q('.stat-small-items')).to_contain_text('BookingSample')
    expect(donut.locator('.dl[data-l="日常商家"]')).to_have_count(1)
    expect(a.q('.distribution-key')).to_have_count(0)
    geometry=donut.evaluate("""svg=>{
      const vb=svg.viewBox.baseVal, labels=[...svg.querySelectorAll('text[data-l]')];
      const outside=labels.filter(t=>t.classList.contains('dlo'));
      const boxes=labels.map(t=>t.getBBox());
      const left=outside.filter(t=>+t.getAttribute('x')<vb.width/2).length;
      const overlap=boxes.some((b,i)=>boxes.slice(i+1).some(c=>b.x<c.x+c.width&&c.x<b.x+b.width&&b.y<c.y+c.height&&c.y<b.y+b.height));
      return {left,right:outside.length-left,overlap,rot:+svg.dataset.rotation,h:vb.height,
        inView:boxes.every(b=>b.x>=0&&b.x+b.width<=vb.width&&b.y>=0&&b.y+b.height<=vb.height)};
    }""")
    assert not geometry['overlap'] and geometry['inView'] and geometry['h']<=240,geometry
    assert geometry['left']==0 and geometry['right']==0,geometry
    if os.getenv('LEDGER_CHART_SCREENSHOT'):
        a.q('.stat-distribution').screenshot(path=os.environ['LEDGER_CHART_SCREENSHOT'])
    a.open_legend()
    expect(a.q('.lgdet .legend').first).to_contain_text('附加商家')
    a.tap('.stat-small-items [data-v="Seven-Eleven"]')
    expect(a.q('#sheet.stat-detail-sheet h2')).to_have_text('Seven-Eleven')
    a.close()
    a.open_legend()
    a.tap('.lgdet [data-v="日常商家"]')
    expect(a.q('#main h1')).to_have_text('日常商家')
    a.open_legend()
    a.tap('.lgdet [data-act="stat-sub"]')
    a.visible('#sheet.stat-detail-sheet')
    a.close()
    for mode in ('D','W','M','Q','Y'):
        a.tap(f'[data-act="stat-mode"][data-k="{mode}"]')
        a.tap('[data-act="stat-nav"][data-d="-1"]')
        assert a.page.evaluate("S.stat.anchor!==TODAY()")
        a.tap('[data-act="stat-today"]')
        assert a.page.evaluate("S.stat.anchor===TODAY()&&S.stat.drill.v==='日常商家'")
        assert a.page.evaluate('S.stat.mode')==mode
    a.tap('#main .top [data-act="back"]')
    a.q('#st-dim').select_option('cat')
    a.tap('[data-act="stat-mode"][data-k="W"]')
    a.tap('[data-act="stat-nav"][data-d="-1"]')
    a.tap('[data-act="stat-today"]')
    assert a.page.evaluate("S.stat.anchor===TODAY()&&S.stat.drill===null&&S.stat.mode==='W'")
    table=a.q('#main .tbl').first
    a.visible('#main .tbl button.tr')
    aligned=table.evaluate("""t=>{
      const lines=[...t.querySelectorAll('.tr')].slice(0,5).map(r=>[...r.children].map(c=>c.getBoundingClientRect().right));
      return lines.every(line=>line.every((edge,i)=>Math.abs(edge-lines[0][i])<1))&&t.scrollWidth<=t.clientWidth;
    }""")
    assert aligned
    a.tap('#main .tbl button.tr')
    assert a.page.evaluate("S.stat.mode==='D'")
    trend=a.q('.mlw').first
    trend.press('End')
    expect(trend.locator('.mltip')).to_be_visible()
    assert int(trend.get_attribute('data-i'))>0
    trend.press('Home')
    assert trend.get_attribute('data-i')=='0'
    trend.press('Escape')
    expect(trend.locator('.mltip')).to_be_hidden()
    a.mark('密集圓環、圖例點選、五種期間回當期、表格列與趨勢鍵盤互動')


def all_pages(a):
    routes = {
        'home':'', 'accts':'', 'proj':'', 'stats':'', 'more':'', 'acct':'a', 'inst':'plan',
        'budget':'', 'projects':'', 'project':'測試專案', 'debts':'', 'debt':'應收款項|測試對象',
        'rules':'', 'tpls':'', 'cats':'', 'catsub':0, 'rates':'', 'backup':'', 'settings':'', 'search':'',
        'cloud':'', 'applepay':'', 'gold':'', 'market':'', 'fx':'', 'recon':'a',
        'invest':'', 'goals':'', 'notify':'', 'merchants':'',
    }
    assert set(routes)==set(a.page.evaluate('Object.keys(PAGES)'))
    for name,record_id in routes.items():
        a.view(name,record_id)
        if name not in ('home','accts','proj','stats','more'):
            a.tap('#main header button[data-act="back"]')
        a.mark(f'功能頁：{name}')


def stats_editor_return(a):
    a.view('stats')
    category = a.page.evaluate("S.cats.exp[0].n")
    a.open_legend()
    a.tap('[data-act="stat-drill"]')
    a.open_legend()
    # 避免其他入口殘留的搜尋多選狀態吞掉明細的輕點。
    a.page.evaluate("S.search.selMode=true;S.search.sel.add('單筆')")
    a.tap('[data-act="stat-sub"]')
    expect(a.q('#sheet.stat-detail-sheet')).not_to_contain_text('點一筆可編輯')
    title = a.q('#sheet.stat-detail-sheet > .sh h2').inner_text()
    row = '#sheet [data-id="單筆"]'
    expect(a.q(row)).to_have_attribute('data-act','edit-rec')
    a.tap(row)
    a.visible('#sheet.ed')
    a.q('#f-n').fill('不應儲存的草稿')
    a.tap('#sheet.ed [data-act="close-sheet"]')
    expect(a.q('#sheet.stat-detail-sheet > .sh h2')).to_have_text(title)
    expect(a.q(row)).not_to_contain_text('不應儲存的草稿')
    a.tap(row)
    a.visible('#sheet.ed')
    a.q('#f-n').fill('修改後的測試記錄')
    a.q('#f-amt').fill('321')
    a.dismiss_calculator()
    a.tap('#sheet.ed [data-act="ef-save"]:not([data-again])')
    expect(a.q('#sheet.stat-detail-sheet > .sh h2')).to_have_text(title)
    expect(a.q(row)).to_contain_text('修改後的測試記錄')
    expect(a.q(row)).to_contain_text('321')
    expect(a.q('#main h1')).to_have_text(category)
    assert a.page.evaluate("S.stat.drill.v===S.cats.exp[0].n&&S.stat.mode==='M'")
    a.close()
    a.mark('統計輕點編輯；取消保留原值，儲存回原明細顯示新金額')
    # 統計明細 → 多類別摘要 → 單項編輯，取消逐層返回。
    a.page.evaluate("""()=>{
      for (const id of ['分項甲','分項乙'])S.byId.get(id).rv=1;
      recompute();render();
    }""")
    a.open_legend()
    a.tap('[data-act="stat-sub"]')
    a.tap('#sheet.stat-detail-sheet [data-act="grp-toggle"]')
    a.visible('#sheet.group-summary')
    a.tap('#sheet.group-summary [data-id="分項甲"]')
    a.visible('#sheet.ed')
    a.tap('#sheet.ed [data-act="close-sheet"]')
    a.visible('#sheet.group-summary')
    a.tap('#sheet.group-summary .summary-tools [data-act="close-sheet"]')
    expect(a.q('#sheet.stat-detail-sheet > .sh h2')).to_have_text(title)
    a.close()
    a.mark('統計多類別摘要與單項編輯逐層返回')


def search_multi_select(a):
    a.view('search')
    a.q('#sq').fill('測試')
    row1='#sres [data-id="單筆"]'
    row2='#sres [data-id="分項甲"]'
    bar='.search-select-bar'
    dialog='.stat-batch-menu[open]'
    a.visible(row1)
    a.tap(row1)
    expect(a.q('#sheet.ed .sh h2')).to_have_text('編輯記錄')
    a.close()
    def select_two():
        a.hold(row1,bar)
        a.tap(row2)
        expect(a.q(bar+' [role="status"]')).to_have_text('已選 2 筆')
        expect(a.q(row1)).to_have_attribute('aria-pressed','true')
        expect(a.q(row2)).to_have_attribute('aria-pressed','true')
    def batch(op):
        a.tap(bar+f' [data-stat-batch="{op}"]')
        a.visible(dialog)
    def submit():
        a.tap(dialog+' [type="submit"]')
        expect(a.q(dialog)).to_have_count(0)
        expect(a.q(bar)).to_be_hidden()
        expect(a.q('#sq')).to_have_value('測試')

    select_two()
    expect(a.q(bar+' [data-act="replace-open"]')).to_be_visible()
    expect(a.q(bar+' [data-act="sel-all-view"]')).to_be_visible()
    batch('delete')
    a.page.keyboard.press('Escape')
    expect(a.q(dialog)).to_have_count(0)
    expect(a.q(bar+' [role="status"]')).to_have_text('已選 2 筆')
    batch('shop')
    a.q(dialog+' #stat-batch-value').fill('測試搜尋商家')
    submit()
    assert a.page.evaluate("['單筆','分項甲'].every(id=>S.byId.get(id).sh==='測試搜尋商家')")
    select_two()
    batch('project')
    a.q(dialog+' #stat-batch-value').fill('測試搜尋專案')
    submit()
    assert a.page.evaluate("['單筆','分項甲'].every(id=>S.byId.get(id).p==='測試搜尋專案')")
    select_two()
    batch('account')
    a.q(dialog+' #stat-batch-value').select_option('b')
    submit()
    assert a.page.evaluate("['單筆','分項甲'].every(id=>S.byId.get(id).a==='b')")
    select_two()
    batch('cat')
    c,sub=a.page.evaluate("(()=>{const c=S.cats.exp[1];return [c.n,c.subs[0]||'']})()")
    a.q(dialog+' #stat-batch-value').select_option(c+'\x01'+sub)
    submit()
    assert a.page.evaluate("([c,s])=>['單筆','分項甲'].every(id=>{const r=S.byId.get(id);return r.c===c&&r.s===s})",[c,sub])
    a.hold(row1,bar)
    a.q('#sq').fill('測試另一筆')
    expect(a.q(bar+' [role="status"]')).to_have_text('已選 0 筆')
    a.tap(bar+' [data-act="sel-done"]')
    expect(a.q(bar)).to_be_hidden()
    a.tap('#main [data-act="back"]')
    assert a.page.evaluate("!S.search.selMode && S.search.sel.size===0")
    a.mark('搜尋輕點編輯、長按多選、批次改四欄，保留搜尋條件')


def stats_multi_select(a):
    a.page.evaluate("""()=>{
      const origin=S.byId.get('單筆');
      S.byId.get('分項甲').s=origin.s;
      S.byId.get('分項乙').s=origin.s;
      recompute();render();
    }""")
    a.view('stats')
    a.open_legend()
    a.tap('[data-act="stat-drill"]')
    a.open_legend()
    a.tap('[data-act="stat-sub"]')
    detail='#sheet.stat-detail-sheet'
    bar='.stat-select-bar'
    dialog='.stat-batch-menu[open]'
    row1=f'{detail} [data-id="單筆"]'
    row2=f'{detail} [data-id="分項甲"]'
    def select_two():
        a.hold(row1,bar)
        a.tap(row2)
        expect(a.q(bar+' [role="status"]')).to_have_text('已選 2 筆')
        expect(a.q(row1)).to_have_attribute('aria-pressed','true')
        expect(a.q(row2)).to_have_attribute('aria-pressed','true')
    def batch(op):
        a.tap(bar+f' [data-stat-batch="{op}"]')
        a.visible(dialog)
    def submit():
        a.tap(dialog+' [type="submit"]')
        expect(a.q(dialog)).to_have_count(0)
        a.visible(detail)
        expect(a.q(bar)).to_be_hidden()
    select_two()
    batch('delete')
    a.page.keyboard.press('Escape')
    expect(a.q(dialog)).to_have_count(0)
    expect(a.q(bar+' [role="status"]')).to_have_text('已選 2 筆')
    a.tap(bar+' [data-stat-batch="done"]')
    expect(a.q(bar)).to_be_hidden()

    for op, name, col in [('shop','測試批次商家','sh'),('project','測試批次專案','p')]:
        select_two()
        batch(op)
        a.q(dialog+' #stat-batch-value').fill(name)
        submit()
        assert a.page.evaluate("([key,value])=>S.byId.get('單筆')[key]===value&&S.byId.get('分項甲')[key]===value&&S.byId.get('分項乙')[key]!==value",[col,name])
    select_two()
    batch('account')
    a.q(dialog+' #stat-batch-value').select_option('c')
    expect(a.q(dialog+' [data-stat-fx="TWD"]')).to_be_visible()
    a.q(dialog+' [data-stat-fx="TWD"]').fill('0.032')
    submit()
    assert a.page.evaluate("['單筆','分項甲'].every(id=>{const r=S.byId.get(id);return r.a==='c'&&r.cu==='TWD'&&r.xr===0.032})")
    assert a.page.evaluate("S.byId.get('分項乙').a==='a'")

    select_two()
    batch('copy')
    submit()
    assert a.page.evaluate("""()=>D.live.filter(r=>!['單筆','分項甲'].includes(r.id)&&
        r.sh==='測試批次商家'&&r.p==='測試批次專案'&&r.a==='c').length===2""")
    select_two()
    batch('cat')
    new_cat,new_sub = a.page.evaluate("(()=>{const c=S.cats.exp.find(x=>x.n!==S.stat.drill.v);return [c.n,c.subs[0]||'']})()")
    a.q(dialog+' #stat-batch-value').select_option(new_cat+'\x01'+new_sub)
    submit()
    expect(a.q(row1)).to_have_count(0)
    assert a.page.evaluate("([c,s])=>['單筆','分項甲'].every(id=>{const r=S.byId.get(id);return r.c===c&&r.s===s})",[new_cat,new_sub])
    a.hold(f'{detail} [data-id="分項乙"]',bar)
    batch('delete')
    submit()
    assert a.page.evaluate("S.byId.get('分項乙').x===1")
    a.close()
    a.mark('統計明細多選、改四欄、複製與確認刪除')


def split_item_menu(a):
    menu = '.sp-item-menu[open]'
    def tile(index):
        return f'[data-sp-item][data-i="{index}"]'
    def hold(index):
        a.hold(tile(index) + ' .cbd', menu)

    a.view('home')
    record = '#main [data-id="單筆"]'
    a.q(record).click(delay=560)
    expect(a.q('.sel-bar')).to_have_count(0)
    expect(a.q('#sheet')).to_be_visible()
    a.close()
    a.tap(record)
    a.visible('#sheet')
    a.close()
    a.mark('首頁不再因長按進入多選，點按仍可開啟記錄')

    a.tap('#main [data-act="grp-toggle"][data-g$="test-group"]')
    a.tap('[data-act="summary-action"][data-op="copy"]')
    expect(a.q('#sheet h2').first).to_have_text('記一筆（複製）')
    a.tap(tile(1))
    hold(0)
    expect(a.q(menu+' h2')).to_have_text('測試分項甲')
    a.page.keyboard.press('Escape')
    expect(a.q(menu)).to_have_count(0)
    expect(a.q('#f-n')).to_have_value('測試分項乙')

    hold(1)
    a.tap(menu+' [data-sp-choice="copy"]')
    expect(a.q('[data-sp-item]')).to_have_count(3)
    expect(a.q('#sp-tot')).to_have_text('$110')
    expect(a.q('#f-n')).to_have_value('測試分項乙')
    hold(2)
    a.tap(menu+' [data-sp-choice="delete"]')
    expect(a.q('[data-sp-item]')).to_have_count(2)

    hold(0)
    a.tap(menu+' [data-sp-choice="delete"]')
    expect(a.q('#f-n')).to_have_value('測試分項乙')
    expect(a.q('#f-amt')).to_have_value('40')
    assert a.page.evaluate("S.byId.get('分項甲').m===-30 && S.byId.get('分項乙').m===-40")
    a.tap('#sheet [data-act="ef-save"]:not([data-again])')
    if a.q('#ef-dup').is_visible():
        a.tap('#sheet [data-act="ef-save"]:not([data-again])')
    expect(a.q('#sheet')).to_have_count(0)
    assert a.page.evaluate("""()=>S.byId.get('分項甲').m===-30 &&
      S.byId.get('分項乙').m===-40 &&
      D.live.some(r=>r.id!=='分項乙' && r.n==='測試分項乙' && r.m===-40 && !r.g)""")
    a.mark('整筆複製後刪除分項，單獨儲存並保留來源')

    a.tap('#main [data-act="grp-toggle"][data-g$="test-group"]')
    a.tap('[data-act="summary-action"][data-op="edit"]')
    hold(0)
    a.tap(menu+' [data-sp-choice="delete"]')
    a.tap('#sheet [data-act="ef-save"]:visible')
    expect(a.q('#sheet.group-summary')).to_be_visible()
    a.close()
    assert a.page.evaluate("S.byId.get('分項甲').x && !S.byId.get('分項乙').x && S.byId.get('分項乙').n==='測試分項乙'")
    a.mark('編輯刪除只動指定分項，保留另一項原 ID')


def backup_text_layout(a):
    a.page.evaluate("""() => {
      window.__ARTIFACT__=false;
      Cloud.user={uid:'fixture',email:'fixture@example.invalid'};
      Cloud.decided=true;
      Cloud.bkMeta={u:Date.now(),n:1,gz:400*1024,live:25000};
      render();
    }""")
    a.view('more')
    a.tap('[data-act="push"][data-p="backup"]')
    a.visible('.backup-meta')
    for width in (402,350):
        a.page.set_viewport_size({'width':width,'height':812})
        b=a.q('[data-act="import-moze"][data-m="append"]')
        expect(b.locator('span')).to_have_text('附加匯入')
        expect(b.locator('small')).to_have_text('略過重複')
        expect(a.q('.backup-meta').locator('..').locator('h3')).to_have_text('雲端備份')
        assert a.page.evaluate("""() => [...document.querySelectorAll('.backup-meta span,.backup-meta + h3,.backup-append span,.backup-append small')].every(e=>{
          const r=document.createRange();r.selectNodeContents(e);
          return r.getClientRects().length===1&&r.getBoundingClientRect().right<=innerWidth;
        })""")
        expect(a.q('.backup-meta').locator('../..')).not_to_contain_text('自動備份')
        a.visible('[data-act="bk-now"]')
        a.visible('[data-act="bk-restore"]')
        a.mark(f'備份與同步文字不折斷：{width}px')
    if os.getenv('LEDGER_BACKUP_SCREENSHOT'):
        a.page.set_viewport_size({'width':402,'height':812})
        a.page.screenshot(path=os.environ['LEDGER_BACKUP_SCREENSHOT'])


def installment_editor_date_scope(a):
    a.page.evaluate("""()=>{
      const group='fixture-installment-scope', dt=TODAY();
      const make=(id,d,m,t='支出')=>({id,a:'a',t,m,dt:addDays(dt,d),tm:'00:00',
        g:group,c:t==='利息'?'利息支出':S.cats.exp[0].n,s:t==='利息'?'利息支出':S.cats.exp[0].subs[0],
        n:t==='利息'?'測試利息':'測試扣款',p:'',sh:'',o:d*10+(t==='利息'?1:0)});
      const rows=[make('scope-prev',-30,-890),make('scope-now',0,-1000),
        make('scope-next',30,-1100),make('scope-interest',30,-40,'利息')];
      for(const r of rows){S.recs.push(r);S.byId.set(r.id,r)}
      S.rules.push({id:group,fq:'I',name:'測試分期日期',total:2990,n:3,rate:1,start:addDays(dt,-30),a:'a'});
      recompute();render();
    }""")
    originals=a.page.evaluate("""() => ['scope-prev','scope-next','scope-interest'].map(id=>JSON.stringify(S.byId.get(id)))""")
    a.view('inst','fixture-installment-scope')
    a.tap('[data-act="edit-rec"][data-id="scope-now"]')
    expect(a.q('[data-sp-item]')).to_have_count(0)
    expect(a.q('#f-amt')).to_have_value('1000')
    assert a.page.evaluate("JSON.stringify(EF.ids)==='[\"scope-now\"]'")
    a.q('#f-amt').fill('1010')
    a.tap('[data-act="ef-save"]')
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate("S.byId.get('scope-now').m===-1010 && S.byId.get('scope-now').g==='fixture-installment-scope'")
    assert a.page.evaluate("""() => ['scope-prev','scope-next','scope-interest'].map(id=>JSON.stringify(S.byId.get(id)))""")==originals

    a.tap('[data-act="edit-rec"][data-id="scope-now"]')
    a.tap('[data-act="ef-del"]')
    a.tap('[data-act="ef-del"][data-armed="1"]')
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate("S.byId.get('scope-now').x")
    assert a.page.evaluate("""() => ['scope-prev','scope-next','scope-interest'].map(id=>JSON.stringify(S.byId.get(id)))""")==originals
    a.mark('儲存與刪除只影響選定的扣款日')

    a.tap('[data-act="edit-rec"][data-id="scope-next"]')
    expect(a.q('[data-sp-item]')).to_have_count(2)
    assert a.page.evaluate("EF.ids.includes('scope-next') && EF.ids.includes('scope-interest') && EF.ids.length===2")
    a.q('#f-amt').fill('1110')
    a.tap('[data-act="ef-save"]')
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate("S.byId.get('scope-interest').t==='利息' && S.byId.get('scope-interest').m===-40 && S.byId.get('scope-next').m===-1110")
    assert a.page.evaluate("JSON.stringify(S.byId.get('scope-prev'))")==originals[0]
    a.mark('同日保留本金及利息，儲存不變更利息類型')


def quick_text_entry(a):
    a.view('home')
    a.open_add()
    a.visible('#quick-modes [data-k="manual"][aria-pressed="true"]')
    before=a.page.evaluate('S.recs.length')
    a.page.context.set_offline(True)
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    expect(a.q('#quick-input')).to_be_focused()
    a.q('#quick-input').fill('午餐牛肉麵 180')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result [data-quick-review="cat"]')).to_have_value('飲食\x01午餐')
    expect(a.q('#quick-save-hint')).to_have_text('請選帳戶。')
    expect(a.q('#quick-result')).to_contain_text('可略')
    assert a.page.evaluate('S.recs.length')==before
    path=os.environ.get('LEDGER_QUICK_SCREENSHOT')
    if path:
        a.page.screenshot(path=path,animations='disabled')
    a.tap('[data-act="quick-mode"][data-k="manual"]')
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    expect(a.q('#quick-input')).to_have_value('午餐牛肉麵 180')
    a.tap('[data-act="quick-apply"]')
    expect(a.q('#f-n')).to_have_value('牛肉麵')
    expect(a.q('#f-amt')).to_have_value('180')
    assert a.page.evaluate("[EF.c,EF.s,EF.a]")==['飲食','午餐','']
    assert a.page.evaluate('S.recs.length')==before
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    expect(a.q('#toast')).to_contain_text('請選擇帳戶')
    a.tap('button.account-trigger[aria-label^="帳戶："]')
    a.tap('#account-picker button[data-option="1"]')
    assert a.page.evaluate('EF.a')=='a'
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    a.page.wait_for_function("S.recs.some(r=>r.n==='牛肉麵'&&r.m===-180)")
    assert a.page.evaluate('S.recs.length')==before+1
    a.mark('離線辨識、保留草稿、套入不寫入、須選帳戶、明確儲存')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('牛肉麵 160')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result')).to_contain_text('依你的記帳歷史')
    expect(a.q('#quick-result [data-quick-review="cat"]')).to_have_value('飲食\x01午餐')
    a.close()
    assert a.page.evaluate('S.recs.length')==before+1
    a.mark('依確認入帳的同名品項建議，關閉不寫入')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    story='今天去公園玩，買了咖啡，之後去家樂福吃火鍋花了499，然後捷運 35，測試現金'
    a.q('#quick-input').fill(story)
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result')).to_contain_text('第 1 / 3 筆')
    expect(a.q('#quick-save-hint')).to_have_text('請填有效金額。')
    assert a.q('#quick-input').bounding_box()['x']<a.q('#quick-result').bounding_box()['x']
    a.tap('[data-act="quick-apply"]')
    expect(a.q('#f-n')).to_have_value('咖啡')
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    expect(a.q('#f-n')).to_have_value('咖啡')
    assert a.page.evaluate('S.recs.length')==before+1
    a.q('#f-amt').fill('70')
    a.tap('button.account-trigger[aria-label^="帳戶："]')
    a.tap('#account-picker button[data-option="1"]')
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    expect(a.q('#quick-result')).to_contain_text('第 2 / 3 筆')
    expect(a.q('#quick-result')).to_contain_text('家樂福')
    expect(a.q('#quick-input')).to_have_value(story)
    assert a.page.evaluate('S.recs.length')==before+2
    a.tap('[data-act="quick-apply"]')
    assert a.page.evaluate('[EF.n,EF.sh,EF.amt,EF.a]')==['火鍋','家樂福','499','']
    a.tap('button.account-trigger[aria-label^="帳戶："]')
    a.tap('#account-picker button[data-option="1"]')
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    expect(a.q('#quick-result')).to_contain_text('第 3 / 3 筆')
    a.tap('[data-act="quick-apply"]')
    assert a.page.evaluate('[EF.amt,EF.a]')==['35','a']
    a.tap('.efbar button[data-act="ef-save"]:not([data-again])')
    a.page.wait_for_function("S.recs.some(r=>r.n==='捷運'&&r.m===-35)")
    assert a.page.evaluate('S.recs.length')==before+4
    a.mark('三筆依序，缺少金額不跳筆，正確帶入商家和帳戶')


def stable_bottom_navigation(a):
    measure='''() => {
      const bar=document.querySelector('.tabbar');
      const plus=bar.querySelector('.plus'), icon=plus.querySelector('svg');
      const bounds=e=>['x','y','width','height'].map(x=>Math.round(e.getBoundingClientRect()[x]*100)/100);
      return [bounds(bar),bounds(plus),bounds(icon),...Array.from(bar.querySelectorAll('.tab')).map(bounds)];
    }'''
    a.view('home')
    home=a.page.evaluate(measure)
    assert home[1][2:]==[50,50],home
    for view,tab in (('accts','accts'),('proj','proj'),('stats','stats'),('more','more')):
        a.view(view)
        assert a.page.evaluate(measure)==home,(view,a.page.evaluate(measure),home)
        expect(a.q('.tabbar [aria-current]')).to_have_attribute('data-v',tab)
    a.view('home')
    assert a.page.evaluate(measure)==home
    expect(a.q('.tabbar [aria-current]')).to_have_class(re.compile('add'))
    a.view('search')
    a.q('#sq').fill('測試')
    a.hold('#sres [data-id="單筆"]','.search-select-bar')
    assert a.page.evaluate(measure)==home
    inset=a.q('.search-select-bar').bounding_box()
    assert inset['y']+inset['height']<=home[0][1]+0.5
    a.open_add()
    expect(a.q('#sheet.ed .sh h2')).to_have_text('記一筆')
    a.close()
    a.mark('五格分頁、搜尋多選導覽位置一樣，加號仍可記帳')


def quick_colloquial_payment(a):
    a.page.evaluate('''()=>{S.accts[0].name='測試銀行信用卡';recompute();render(true)}''')
    a.view('home')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    before=a.page.evaluate('S.recs.length')
    a.q('#quick-input').fill('今天去公園玩，用測試信用卡買了88元7-eleven的水')
    a.q('#quick-input').press('Enter')
    for key,value in [('n','水'),('amt','88'),('cat','飲食\x01飲料'),('a','a')]:
        expect(a.q(f'#quick-result [data-quick-review="{key}"]')).to_have_value(value)
    expect(a.q('#quick-result')).to_contain_text('7-Eleven')
    a.tap('[data-act="quick-apply"]')
    assert a.page.evaluate('[EF.n,EF.amt,EF.a,EF.sh,EF.c,EF.s]')==['水','88','a','7-Eleven','飲食','飲料']
    a.close()
    assert a.page.evaluate('S.recs.length')==before
    a.mark('付款帳戶、商家、品項與金額填到各自欄位，未儲存不入帳')

def quick_context_and_fuzzy_choices(a):
    a.page.evaluate('''()=>{
      S.accts[0].name='晨光銀行信用卡';
      S.recs[0].p='XYZ-4321';recompute();render(true);
    }''')
    a.view('home')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    before=a.page.evaluate('S.recs.length')
    a.q('#quick-input').fill('三天前的8點，在書店買了一本書，花了我九十元。晨光信用卡')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result')).to_contain_text('第 1 / 1 筆')
    expect(a.q('#quick-result')).to_contain_text('待確認')
    expect(a.q('[data-act="quick-apply"]')).to_be_disabled()
    a.tap('[data-act="quick-time"][data-t="20:00"]')
    a.tap('[data-act="quick-apply"]')
    assert a.page.evaluate('[EF.amt,EF.sh,EF.tm,EF.dt,EF.a,TODAY(),addDays(TODAY(),-3)]')[0:3]==['90','書店','20:00']
    assert a.page.evaluate('EF.dt===addDays(TODAY(),-3)&&EF.a==="a"')
    a.close()
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('用晨光信用在星巴買了88元的咖啡，XYZ-4322')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result')).to_contain_text('可能的帳戶')
    a.tap('[data-act="quick-account"][data-a="a"]')
    a.tap('[data-act="quick-shop"]')
    a.tap('[data-act="quick-project"]')
    a.tap('[data-act="quick-apply"]')
    assert a.page.evaluate('[EF.n,EF.amt,EF.a,EF.sh,EF.p]')==['咖啡','88','a','星巴克','XYZ-4321']
    a.close()
    assert a.page.evaluate('S.recs.length')==before
    a.mark('時間待確認才可套入，模糊候選須點選，帳目未變更')

def atomic_backup_and_remote_storage(a):
    a.page.evaluate('''async()=>{
      await DB.putRecs(S.recs);
      await DB.putKV('accts',S.accts);
      await DB.putKV('prerestore',{originalRecovery:true});
      window.replacement=backupObj();
      window.replacement.recs=window.replacement.recs.slice(0,2);
    }''')
    rejected=a.page.evaluate('''async()=>{
      const original=DB.run;
      DB.run=function(stores,fn){
        return original.call(this,stores,tx=>{
          if(stores.length===2){
            const handle=tx.objectStore.bind(tx);
            tx.objectStore=name=>{
              const store=handle(name);
              if(name==='kv'){
                const put=store.put.bind(store);
                store.put=(value,key)=>{
                  if(key==='settings')throw Error('synthetic database rejection after clearing records');
                  return put(value,key);
                };
              }
              return store;
            };
          }
          fn(tx);
        });
      };
      try{await restoreFrom(window.replacement,true);return false;}
      catch(e){return e.name==='Error'&&e.message.includes('原有帳目未變更')}
      finally{DB.run=original}
    }''')
    assert rejected
    assert a.page.evaluate('''async()=>{
      const persisted=await DB.load();
      return persisted.recs.length===6&&S.recs.length===6&&persisted.kv.prerestore.originalRecovery===true;
    }''')
    a.page.reload()
    a.page.wait_for_function('S.ready')
    assert a.page.evaluate('S.recs.length')==6
    result=a.page.evaluate('''async()=>{
      const next=backupObj();next.recs=next.recs.slice(0,2);
      await restoreFrom(next,true);
      const d=await DB.load();
      const pre=d.kv.prerestore;
      return [d.recs.length,S.recs.length,pre.live];
    }''')
    assert result==[2,2,6]
    a.mark('真 IndexedDB：還原中途失敗回滾、重開維持原帳，正常還原有復原點')
    a.page.evaluate('''()=>{
      window.fixturePutRecs=DB.putRecs;DB.putRecs=()=>Promise.reject(Error('synthetic storage denial'));
      Cloud.user={uid:'fake-user'};Cloud.state='ok';Cloud.online=true;Cloud.markSum=()=>{};
    }''')
    rejected=a.page.evaluate('''async()=>{
      const row={...S.recs[0],id:'remote-sample',m:-57,u:20};
      await Cloud.queueIncomingRows([row]); return [S.byId.has(row.id),Cloud.localIncoming.size,Cloud.label()];
    }''')
    assert rejected[:2]==[False,1] and '尚未存到' in rejected[2]
    a.page.evaluate('''()=>{
      DB.putRecs=window.fixturePutRecs;delete window.fixturePutRecs;
    }''')
    a.page.wait_for_function("!Cloud.localIncoming.size && S.byId.has('remote-sample')",timeout=5500)
    assert a.page.evaluate("async()=> (await DB.load()).recs.some(r=>r.id==='remote-sample'&&r.m===-57)")
    a.page.reload()
    a.page.wait_for_function('S.ready')
    assert a.page.evaluate("S.byId.get('remote-sample')?.m")==-57
    a.mark('雲端變更拒寫不先顯示、自動重試、重開後仍在本機')

def record_editor_keeps_location(a):
    a.page.evaluate('''()=>{
      const seed=S.byId.get('單筆');
      for(let i=1;i<=30;i++){
        const r={...seed,id:'return-'+i,n:'定位測試 '+String(i).padStart(2,'0'),tm:'12:'+String(i).padStart(2,'0'),o:i};
        S.recs.push(r);S.byId.set(r.id,r);
      }
      S.calCol=true;recompute();render();
    }''')
    row='#main [data-id="return-15"]'
    def edit_in_list(location):
        node=a.q(row)
        node.scroll_into_view_if_needed()
        before=node.bounding_box()['y']
        a.tap(row)
        a.q('#f-n').fill('定位測試 15（已改）')
        a.tap('#sheet.ed [data-act="ef-save"]:not([data-again])')
        expect(a.q('#sheet.ed')).to_have_count(0)
        expect(node).to_have_class(re.compile('record-returned'))
        if location=='search':
            a.page.wait_for_timeout(650)  # Past the editor's last keyboard scroll correction.
        assert abs(node.bounding_box()['y']-before)<=5,(location,before,node.bounding_box()['y'])
        assert '已改' in node.inner_text()
    a.view('home')
    edit_in_list('home')
    a.view('search');a.q('#sq').fill('定位測試')
    edit_in_list('search')
    expect(a.q('#sq')).to_have_value('定位測試')
    a.view('stats')
    c=a.page.evaluate('S.cats.exp[0].n')
    a.action('stat-sub',v=c)
    target='#sheet .row[data-id="return-15"]'
    node=a.q(target)
    node.scroll_into_view_if_needed()
    before=node.bounding_box()['y']-a.q('#sb').bounding_box()['y']
    a.tap(target)
    a.q('#f-n').fill('定位測試 15（統計已改）')
    a.tap('#sheet.ed [data-act="ef-save"]:not([data-again])')
    expect(a.q('#sheet.stat-detail-sheet')).to_be_visible()
    expect(node).to_have_class(re.compile('record-returned'))
    after=node.bounding_box()['y']-a.q('#sb').bounding_box()['y']
    assert abs(after-before)<=5,(before,after)
    expect(node).to_contain_text('統計已改')
    a.close()
    a.mark('首頁、搜尋、統計儲存後還在同一筆位置，搜尋條件保留')


def design_audit_polish(a):
    a.view('search')
    filters=a.q('#s-filters')
    expect(filters).not_to_have_attribute('open','')
    a.q('#sq').fill('不可能出現的測試品項')
    expect(a.q('#sresWrap .empty')).to_contain_text('沒有符合條件')
    a.q('#sq').fill('')
    a.tap('#s-filters summary')
    a.q('#s-type').select_option('支出')
    expect(a.q('#s-filter-count')).to_contain_text('已套用 1 項')
    expect(a.q('#s-type')).to_be_visible()
    a.tap('#s-filters summary')
    expect(a.q('#s-type')).to_be_hidden()
    expect(a.q('#s-filter-count')).to_contain_text('已套用 1 項')
    expect(a.q('#sres [data-id="單筆"]')).to_be_visible()
    a.view('stats')
    category=a.page.evaluate('S.cats.exp[0].n')
    a.action('stat-sub',v=category)
    a.visible('#sheet .stat-sheet-title .hint')
    expect(a.q('#sheet .stat-sheet-title .hint')).to_contain_text('支出')
    a.tap('#sheet .stat-select-trigger')
    a.tap('#sheet .row[data-id="單筆"]')
    expect(a.q('#sheet .stat-select-bar [role="status"]')).to_have_text('已選 1 筆')
    a.tap('#sheet .stat-select-trigger')
    expect(a.q('#sheet .stat-select-bar')).to_be_hidden()
    a.tap('#sheet .row[data-id="單筆"]')
    a.q('#f-n').fill('保留測試草稿')
    expect(a.q('#scrim')).not_to_have_attribute('data-act','close-sheet')
    a.page.keyboard.press('Escape')
    expect(a.q('#f-n')).to_have_value('保留測試草稿')
    a.tap('#sheet.ed button[data-act="close-sheet"]')
    a.visible('#sheet.stat-detail-sheet.sheet-restored')
    assert a.page.evaluate("getComputedStyle(document.querySelector('#sheet')).animationName")=='none'
    a.close()
    a.mark('搜尋篩選與空態、統計可見多選、草稿不誤關、回明細不重播動畫')


def flow_position_and_reading(a):
    a.page.evaluate('''()=>{
      const orig=S.byId.get('單筆'), day=TODAY();
      for(let i=0;i<35;i++){
        const r={...orig,id:'flow-'+i,n:'定位帳目 '+i,sh:'很長的測試商家名稱',p:'測試專案名稱',tm:'12:'+String(i).padStart(2,'0'),o:i,m:-115-i};
        S.recs.push(r);S.byId.set(r.id,r)
      }
      S.calCol=true;recompute();render();
    }''')
    a.view('home')
    listbox=a.q('#main.shell.home')
    row=a.q('#main [data-id="flow-15"]')
    row.scroll_into_view_if_needed()
    home_y=listbox.evaluate('e=>e.scrollTop')
    assert home_y>0
    a.tap('#main [data-p="search"]')
    a.q('#sq').fill('定位帳目')
    meta=a.q('#sres [data-id="flow-15"] .record-meta-pairs > span')
    expect(meta).to_have_count(4)
    assert '很長的測試商家名稱' in meta.nth(2).inner_text()
    pos=[n['y'] for n in (meta.nth(i).bounding_box() for i in range(4))]
    assert pos[0]==pos[1] and pos==sorted(pos),pos  # v5.0.58 起附加欄位依寬度自動換行
    a.tap('#main header [data-act="back"]')
    assert abs(listbox.evaluate('e=>e.scrollTop')-home_y)<=3
    row_top=row.bounding_box()['y']
    a.tap('#main [data-id="flow-15"]')
    a.q('#f-n').fill('定位帳目 15 已改')
    a.tap('#sheet [data-act="ef-save"]:not([data-again])')
    expect(row).to_have_class(re.compile('record-returned'))
    # A new sync receipt adds height above the list; measure the visible row, not the scrollbar.
    assert abs(row.bounding_box()['y']-row_top)<=5,(row_top,row.bounding_box()['y'])
    a.tap('#main [data-id="flow-15"]')
    a.tap('#sheet [data-act="ef-copy"]')
    expect(a.q('#sheet [data-act="ef-save"]:not([data-again])')).to_have_text('儲存副本')
    a.q('#f-n').fill('副本 確認測試')
    a.tap('#sheet [data-act="ef-save"]:not([data-again])')
    if a.q('#ef-dup').is_visible():
        a.tap('#sheet [data-act="ef-save"]:not([data-again])')
    expect(a.q('#sheet')).to_have_count(0)
    expect(row).to_have_class(re.compile('record-returned'))
    assert abs(row.bounding_box()['y']-row_top)<=5,(row_top,row.bounding_box()['y'])
    assert a.page.evaluate("D.live.some(r=>r.id!=='flow-15'&&r.n==='副本 確認測試')")
    a.mark('首頁內層捲動：搜尋返回、編輯、儲存副本均保留；附加欄位依序換行')

    a.view('stats')
    a.q('#st-sh').select_option('很長的測試商家名稱')
    a.tap('[data-act="stat-mode"][data-k="M"]')
    a.open_legend()
    item=a.q('.lgdet [data-act="stat-drill"]').first
    item.scroll_into_view_if_needed()
    item.evaluate("el=>el.scrollIntoView({block:'center'})")   # 分頁列讓項目更靠下，先置中避免點擊時才捲動
    start=a.page.evaluate('window.scrollY')
    label=item.get_attribute('data-v')
    a.tap('.lgdet [data-act="stat-drill"]')
    expect(a.q('#main h1')).to_have_text(label)
    down=a.q('.tbl [data-act="stat-goto"]').first
    down.scroll_into_view_if_needed()
    middle=a.page.evaluate('window.scrollY')
    a.tap('.tbl [data-act="stat-goto"]')
    assert a.page.evaluate("S.stat.mode!=='M'")
    back=a.q('#main header [data-act="back"]')
    expect(back).to_have_text('')
    expect(back).to_have_attribute('aria-label','返回上一層統計')
    assert back.bounding_box()['width']>=44 and back.bounding_box()['height']>=44
    expect(back.locator('svg')).to_be_visible()
    a.tap('#main [data-act="back"]')
    assert a.page.evaluate("S.stat.mode==='M'&&S.stat.drill!==null")
    assert abs(a.page.evaluate('window.scrollY')-middle)<=5
    a.tap('#main [data-act="back"]')
    expect(a.q('#st-sh')).to_have_value('很長的測試商家名稱')
    expect(item).to_be_focused()
    assert abs(a.page.evaluate('window.scrollY')-start)<=5
    a.mark('統計分類、期間逐層返回，保留商家、統計期間、捲動和原入口')


def quick_review_save_without_form(a):
    a.view('home')
    before=a.page.evaluate('S.recs.length')
    a.page.context.set_offline(True)
    def recognize(text):
        a.q('#quick-input').fill(text)
        a.q('#quick-input').press('Enter')
    def start(text):
        a.open_add()
        a.tap('[data-act="quick-mode"][data-k="ai"]')
        recognize(text)
    save='[data-act="quick-save"]'
    start('午餐牛肉麵 80，咖啡60')
    expect(a.q(save)).to_be_disabled()
    expect(a.q('#quick-result [data-quick-review="n"]')).to_have_value('牛肉麵')
    a.q('#quick-result [data-quick-review="amt"]').fill('88')
    a.tap('#quick-result .account-trigger:has(+ #quick-review-account)')
    expect(a.q('#account-picker')).to_have_count(1)
    a.q('#account-picker .account-option').filter(has_text='測試現金').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#quick-review-account')).to_have_value('a')
    expect(a.q(save)).to_be_enabled()
    assert a.page.evaluate('S.recs.length')==before
    a.tap(save)
    expect(a.q('#quick-result')).to_contain_text('第 2 / 2 筆')
    assert a.page.evaluate("S.recs.some(r=>r.n==='牛肉麵'&&r.m===-88&&r.a==='a')")
    assert a.q('#f-amt').count()==0
    a.tap('#quick-result .account-trigger:has(+ #quick-review-account)')
    expect(a.q('#account-picker')).to_have_count(1)
    a.q('#account-picker .account-option').filter(has_text='測試銀行').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#quick-review-account')).to_have_value('b')
    expect(a.q(save)).to_be_enabled()
    a.tap(save)
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate("S.recs.some(r=>r.n==='咖啡'&&r.m===-60&&r.a==='b')")
    assert a.page.evaluate('S.recs.length')==before+2
    a.mark('原地更正金額並選帳戶，多筆不用跳到完整表單')
    start('08:00 午餐麵 123 測試現金')
    expect(a.q(save)).to_be_enabled()
    a.tap(save)
    expect(a.q('#quick-save-hint')).to_contain_text('可能重複')
    assert a.page.evaluate('S.recs.length')==before+2
    expect(a.q(save)).to_have_text('仍要儲存這筆')
    a.close()
    start('午餐便當 108 測試現金')
    a.page.evaluate("()=>{window.testPut=DB.putRecs;DB.putRecs=()=>Promise.reject(Error('test storage denial'))}")
    a.tap(save)
    expect(a.q('#toast')).to_contain_text('記錄未能寫入此裝置')
    expect(a.q(save)).to_be_enabled()
    assert a.page.evaluate('S.recs.length')==before+2
    assert a.q('#f-amt').count()==0
    a.page.evaluate("()=>{DB.putRecs=window.testPut;delete window.testPut}")
    a.tap(save)
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate('S.recs.length')==before+3
    a.mark('重複要再確認，本機寫入失敗不跳筆，可原地重試')


def latest_save_cloud_receipt(a):
    a.view('home')
    badge=a.q('#ledger-save-receipt')
    expect(badge).to_be_hidden()
    def save(text):
        a.open_add()
        a.tap('[data-act="quick-mode"][data-k="ai"]')
        a.q('#quick-input').fill(text)
        a.q('#quick-input').press('Enter')
        expect(a.q('[data-act="quick-save"]')).to_be_enabled()
        a.tap('[data-act="quick-save"]')
        expect(a.q('#sheet.ed')).to_have_count(0)
    save('午餐便當 121 測試現金')
    expect(badge).to_contain_text('僅存本機')
    a.page.evaluate('''()=>{
      window.commits=[];
      window.firebase={firestore:{FieldPath:class{}}};
      Object.assign(Cloud,{user:{uid:'receipt-fixture'},decided:true,state:'ok',online:false,
        markSum:()=>{},pushKV:()=>{},base:()=>({collection:()=>({doc:()=>({})})}),
        db:{batch:()=>({set(){},commit(){return new Promise((resolve,reject)=>commits.push({resolve,reject}))}})}
      });
      refreshCloudUI();
    }''')
    expect(badge).to_be_hidden()
    save('午餐麵 70 測試現金')
    expect(badge).to_contain_text('離線待上傳')
    a.page.wait_for_function('commits.length===1')
    a.page.evaluate('''()=>{
      Cloud.online=true;
      Cloud.touch({metadata:{fromCache:false}});
    }''')
    expect(badge).to_contain_text('待上傳')
    expect(badge).not_to_contain_text('已上傳')
    save('午餐雞腿飯 105 測試現金')
    a.page.evaluate('()=>commits[0].resolve()')
    a.page.wait_for_function('commits.length===2')
    expect(badge).not_to_contain_text('已上傳')   # Earlier record's ack is insufficient.
    a.page.evaluate("()=>commits[1].reject({code:'permission-denied'})")
    expect(badge).to_contain_text('上傳尚未完成')
    a.page.evaluate("()=>{Cloud.err='';Cloud.state='ok';Cloud.drain();}")
    a.page.wait_for_function('commits.length===3')
    a.page.evaluate('()=>commits[2].resolve()')
    expect(badge).to_contain_text('已上傳雲端')
    a.page.evaluate("()=>{Cloud.user={uid:'different-account'};refreshCloudUI();}")
    expect(badge).to_be_hidden()
    a.mark('無帳號、離線、待傳、讀取成功未誤判、拒絕、重試成功、換帳號')


def account_chart_values(a):
    a.page.evaluate("""()=>{
      const old=new Date(TODAY()+'T12:00:00');old.setDate(old.getDate()-7);
      const dt=new Date(old.getTime()-old.getTimezoneOffset()*60000).toISOString().slice(0,10);
      for(const [id,t,m] of [['old-exp','支出',-321],['old-inc','收入',654]]){
        S.recs.push({id,t,m,dt,tm:'08:00',a:'a',n:id,c:S.cats[t==='收入'?'inc':'exp'][0].n});
      }
      S.byId=new Map(S.recs.map(r=>[r.id,r]));recompute();render();
    }""")
    a.view('accts')
    chart=a.q('.acct-trend')
    tip=chart.locator('.mltip')
    guide=chart.locator('.mlx')
    for mode in 'DMYW':
        a.action('acct-period');a.action('acct-chart', k=mode)
        expect(chart).to_have_count(1)
        expect(guide).to_have_count(1)
        assert chart.locator('.acct-plot text[text-anchor="middle"]').count()>0
        expect(chart.locator('.acct-plot circle.md')).to_have_count(0)
        expect(guide).to_have_css('visibility','hidden')
        chart.focus()
        chart.press('End')
        expect(tip).to_be_visible()
        expect(guide).to_have_css('visibility','visible')
        expect(tip.locator(':scope > span')).to_have_count(3)
        expect(tip).to_contain_text('淨資產')
        expect(chart.locator('[aria-live]')).to_contain_text('收入')
        chart.press('ArrowLeft')
        expect(tip).to_be_visible()
        chart.press('Escape')
        expect(tip).to_be_hidden()
        expect(guide).to_have_css('visibility','hidden')
    svg=chart.locator('svg')
    for part in ['.acct-plot']:
        plot=chart.locator(part)
        plot.evaluate("el=>el.scrollIntoView({block:'center'})")
        b,p=svg.bounding_box(),plot.bounding_box()
        meta=chart.evaluate('(el)=>JSON.parse(el.dataset.ml)')
        i=meta['n']-2
        prev_x=b['x']+b['width']*(meta['L']+(meta['W']-meta['L']-meta['R'])*(i+.5)/meta['n'])/meta['W']
        if True:
            # Press the red bar, not just the guide's center.
            prev_x+=b['width']*meta['s'][0]['dx']/meta['W']
        next_x=prev_x+b['width']*(meta['W']-meta['L']-meta['R'])/meta['W']/meta['n']
        y=p['y']+p['height']*.45
        a.page.mouse.move(prev_x,y)
        expect(tip).to_be_hidden()
        if a.page.context.browser.browser_type.name=='chromium':
            cdp=a.page.context.new_cdp_session(a.page)
            cdp.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':prev_x,'y':y}]})
            a.page.wait_for_timeout(650)
        else:
            cdp=None
            a.page.mouse.down()
        expect(tip).to_contain_text(meta['tips'][i])
        expect(tip).to_contain_text('321')
        expect(tip).to_contain_text('654')
        expect(tip).to_contain_text('淨資產')
        acct_guide=guide.evaluate("""(g)=>{
          const svg=g.ownerSVGElement, x=g.x1.baseVal.value;
          const lower=svg.querySelector('.acct-plot').getBoundingClientRect(),upper=lower;
          const tip=svg.closest('.acct-trend').querySelector('.mltip').getBoundingClientRect();
          const b=g.getBoundingClientRect();
          return {one:x===g.x2.baseVal.value, spans:b.top<upper.bottom && b.bottom>upper.top, tipFits:tip.left>=0 && tip.right<=innerWidth && tip.top>=0 && tip.bottom<=document.querySelector('.tabbar').getBoundingClientRect().top};
        }""")
        assert all(acct_guide.values()), acct_guide
        if os.environ.get('LEDGER_CHART_SCREENSHOT'):
            a.page.screenshot(path=os.environ['LEDGER_CHART_SCREENSHOT'])
        if cdp:
            cdp.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':next_x,'y':y}]})
        else:
            a.page.mouse.move(next_x,y)
        expect(tip).to_contain_text(meta['tips'][-1])
        if cdp:
            cdp.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
            cdp.detach()
        else:
            a.page.mouse.up()
        expect(tip).to_be_hidden()
        expect(guide).to_have_css('visibility','hidden')
    a.mark('帳戶圖單一組合圖（無資料點圓點），手勢或鍵盤可查看同一期的三個數值')


def quick_payment_clause(a):
    a.page.evaluate("""()=>{
      S.accts[0].name='錢包';recompute();render();
    }""")
    a.view('home')
    before=a.page.evaluate('S.recs.length')
    a.page.context.set_offline(True)
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('晚餐吃水餃，錢包80元')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result')).to_contain_text('第 1 / 1 筆')
    for key,value in [('n','水餃'),('amt','80'),('cat','飲食\x01晚餐'),('a','a')]:
        expect(a.q(f'#quick-result [data-quick-review="{key}"]')).to_have_value(value)
    assert a.page.evaluate('S.recs.length')==before
    if os.environ.get('LEDGER_PAYMENT_SCREENSHOT'):
        a.page.locator('#quick-input').blur()
        a.page.screenshot(path=os.environ['LEDGER_PAYMENT_SCREENSHOT'])
    a.tap('[data-act="quick-save"]')
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert a.page.evaluate('S.recs.length')==before+1
    assert a.page.evaluate("S.recs.some(r=>r.n==='水餃'&&r.m===-80&&r.a==='a'&&r.c==='飲食'&&r.s==='晚餐')")
    a.mark('付款片段帶入同筆，確認後才寫入唯一一筆')



def quick_account_one_tap(a):
    a.view('home')
    a.page.evaluate('''()=>{
      S.accts.push({id:'fixture-card',name:'虛構銀行信用卡',grp:'信用卡',cur:'TWD',init:0});
      recompute();render();
    }''')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('腳踏車租借，$31，虛構信用卡卡')
    a.q('#quick-input').press('Enter')
    expect(a.q('#quick-result h3')).to_have_text('第 1 / 1 筆')
    expect(a.q('#quick-review-account')).to_have_value('fixture-card')
    expect(a.q('#quick-result [data-quick-review="n"]')).to_have_value('腳踏車租借')
    expect(a.q('#quick-result [data-quick-review="amt"]')).to_have_value('31')
    a.tap('#quick-result .account-trigger:has(+ #quick-review-account)')
    expect(a.q('#account-picker .account-option[aria-pressed="true"]')).to_contain_text('虛構銀行信用卡')
    a.tap('#account-picker [data-act="account-picker-close"]')
    expect(a.q('#quick-review-account')).to_have_value('fixture-card')
    a.tap('#quick-result .account-trigger:has(+ #quick-review-account)')
    a.q('#account-picker .account-option').filter(has_text='測試現金').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#quick-review-account')).to_have_value('a')
    expect(a.q('#quick-result .account-trigger:has(+ #quick-review-account)')).to_be_focused()
    expect(a.q('#quick-result [data-quick-review="amt"]')).to_have_value('31')
    if os.environ.get('LEDGER_ACCOUNT_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_ACCOUNT_SCREENSHOT'])
    a.tap('[data-act="quick-mode"][data-k="manual"]')
    if not a.q('#f-a').count():
        a.tap('[data-act="ef-pcancel"]')
    a.tap('.account-trigger:has(+ #f-a)')
    a.q('#account-picker .account-option').filter(has_text='虛構銀行信用卡').tap()
    expect(a.q('#account-picker')).to_have_count(0)
    expect(a.q('#f-a')).to_have_value('fixture-card')
    a.mark('信用卡重複尾字合併同一筆，快記與一般記帳各一次選定')



def multi_merchant_title(a):
    a.page.evaluate("""()=>{
      const a=S.byId.get('分項甲'),b=S.byId.get('分項乙');
      Object.assign(a,{sh:'範例商店甲',s:'樣本分類甲',n:''});
      Object.assign(b,{sh:'範例商店乙',s:'樣本分類乙',n:''});
      recompute();render();
    }""")
    group='.home-recon [data-act="grp-toggle"]'
    expect(a.q(group+' .home-scan-title')).to_have_text('多類別')
    expect(a.q(group)).not_to_contain_text('2 個商家')
    expect(a.q(group+' .home-scan-amount')).to_have_text('-$70')
    if os.environ.get('LEDGER_GROUP_HOME_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_GROUP_HOME_SCREENSHOT'])
    a.tap(group)
    sheet='#sheet.group-summary'
    expect(a.q(sheet+' .summary-total b').first).to_have_text('多類別')
    expect(a.q(sheet+' dl')).to_contain_text('2 個商家')
    for shop in ['範例商店甲','範例商店乙']:
        expect(a.q(sheet+' .summary-items')).to_contain_text(shop)
    a.mark('跨商家且未命名的群組，首頁與明細標題一致，保留商家和金額')
    if os.environ.get('LEDGER_GROUP_DETAIL_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_GROUP_DETAIL_SCREENSHOT'])
    a.close()
    a.page.evaluate("""()=>{
      S.byId.get('分項乙').sh='範例商店甲';recompute();render();
    }""")
    expect(a.q(group+' .home-scan-title')).to_have_text('範例商店甲')
    a.tap(group)
    expect(a.q(sheet+' .summary-total b').first).to_have_text('範例商店甲')
    a.close()
    a.page.evaluate("""()=>{
      S.byId.get('分項乙').sh='範例商店乙';
      S.byId.get('分項甲').gn='已命名的群組';recompute();render();
    }""")
    expect(a.q(group+' .home-scan-title')).to_have_text('已命名的群組')
    a.tap(group)
    expect(a.q(sheet+' .summary-total b').first).to_have_text('已命名的群組')
    a.mark('單一商家與自訂群組名稱維持原樣')


def home_project_count_label(a):
    label = '.home-recon [data-g$="test-group"] .home-scan-extra'
    group = '.home-recon [data-g$="test-group"]'
    a.page.evaluate("""()=>{
      S.byId.get('分項甲').p='示範甲';
      S.byId.get('分項乙').p='示範乙';
      recompute();render();
    }""")
    expect(a.q(label)).to_have_text('專案 2 個')
    expect(a.q(group)).not_to_contain_text('專案 2 個專案')
    if os.environ.get('LEDGER_PROJECT_COUNT_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_PROJECT_COUNT_SCREENSHOT'])
    a.page.evaluate("""()=>{
      S.byId.get('分項乙').p='';recompute();render();
    }""")
    expect(a.q(label)).to_have_text('專案 2 個')
    a.page.evaluate("""()=>{
      S.byId.get('分項乙').p='示範甲';recompute();render();
    }""")
    expect(a.q(label)).to_have_text('專案 示範甲')
    expect(a.q('.home-recon [data-id="單筆"] .home-scan-extra')).to_have_text('專案 測試專案')
    a.page.evaluate("""()=>{
      S.byId.get('分項甲').p='';S.byId.get('分項乙').p='';recompute();render();
    }""")
    expect(a.q(label)).to_have_count(0)
    a.mark('首頁多專案顯示「專案 2 個」，單一專案及未指定的顯示規則不變')


def compact_stat_summary(a):
    a.view('stats')
    a.page.evaluate("""()=>{
      const old=S.byId.get('單筆'),year=TODAY().slice(0,4);
      Object.assign(old,{m:-1523456});
      S.recs.push({...old,id:'fixture-prev-year',dt:(+year-1)+'-01-01',m:-2534567});
      recompute();Object.assign(S.stat,{mode:'Y',dim:'cat',tab:'cat'});render();
    }""")
    kv = '.stat-kv-triple'
    chart = '.stat-distribution .spread-donut'
    expect(a.q(kv+' .lbl')).to_have_text(['總支出','日平均','比上一期'])
    a.visible(chart)
    def verify_layout():
        return a.page.evaluate("""()=>{
          const k=document.querySelector('.stat-kv-triple'),p=document.querySelector('.stat-distribution>.hint'),
            chart=document.querySelector('.stat-distribution .spread-donut');
          const [total,avg,compare]=[...k.children].map(x=>x.getBoundingClientRect());
          const fits=[...k.querySelectorAll('.v')].every(x=>x.scrollWidth<=x.clientWidth);
          const sameRow=total.top===avg.top&&avg.top===compare.top&&total.right<=avg.left&&avg.right<=compare.left;
          const top=chart.getBoundingClientRect().top;
          const compact=top-p.getBoundingClientRect().bottom<=4;
          return {fits,sameRow,compact,top};
        }""")
    layout=verify_layout()
    assert layout['fits'] and layout['sameRow'] and layout['compact'], layout
    if os.environ.get('LEDGER_STATS_COMPACT_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_STATS_COMPACT_SCREENSHOT'])
    a.page.add_style_tag(content='.stat-kv-triple{grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px 16px}.stat-distribution>.hint{margin:1em 0}.stat-distribution>.donutwrap{margin-top:12px}')
    assert verify_layout()['top']-layout['top']>=35, layout
    a.mark('年度統計的三個摘要並排，圓環上移至少 35px')


def full_group_detail_labels(a):
    a.page.evaluate("""()=>{
      const [short,long]=S.recs.filter(r=>r.g==='test-group');
      Object.assign(short,{sh:'測試商家',p:'社區設備案',a:'b',o:0});
      Object.assign(long,{sh:'測試商店',p:'社區維護與設備更新專案'.repeat(4),a:'c',o:1});
      S.accts[1].name='示範銀行信用卡';
      S.accts[2].name='DemoInternationalAccount'.repeat(5);
      recompute();render();
    }""")
    a.tap('#main [data-act="grp-toggle"][data-g$="test-group"]')
    sheet = '#sheet.group-summary'
    short = f'{sheet} [data-id="分項甲"]'
    long = f'{sheet} [data-id="分項乙"]'
    expect(a.q(short+' .ppill')).to_have_text('社區設備案')
    expect(a.q(short+' .apill')).to_have_text('示範銀行信用卡')
    expect(a.q(long+' .ppill')).to_have_text('社區維護與設備更新專案'*4)
    expect(a.q(long+' .apill')).to_have_text('DemoInternationalAccount'*5)
    screenshots = os.environ.get('LEDGER_DETAIL_SCREENSHOT')
    if screenshots:
        a.page.screenshot(path=screenshots)
    for selector in [short,long]:
        fits = a.q(selector).evaluate("""row=>{
          const meta=row.querySelector('.summary-meta'), shop=meta.querySelector('.s'),
            labels=meta.querySelector('.hlabels'), p=shop.getBoundingClientRect(),
            q=labels.getBoundingClientRect(), r=row.getBoundingClientRect();
          const children=[...meta.querySelectorAll('.ppill,.apill,small')];
          return meta.scrollWidth<=meta.clientWidth &&
            (p.bottom<=q.top || p.right<=q.left) &&
            (row.dataset.id!=='分項甲' || p.bottom>q.top) &&
            children.every(el=>{
              const range=document.createRange();range.selectNodeContents(el);
              const style=getComputedStyle(el);
              return style.whiteSpace==='normal' && style.textOverflow==='clip' &&
                [...range.getClientRects()].every(b=>b.left>=r.left-1&&b.right<=r.right+1&&b.bottom<=r.bottom+1);
            });
        }""")
        assert fits, selector
    a.tap(short)
    expect(a.q('#sheet.ed')).to_be_visible()
    a.tap('#sheet.ed [data-act="close-sheet"]:visible')
    expect(a.q(sheet)).to_be_visible()
    a.mark('多類別短標籤同列、長標籤完整換行，點擊編輯可回明細')
def quick_category_first_tap(a):
    a.view('home')
    a.open_add()
    a.page.evaluate("EF.tm='19:10'")
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('拉麵480測試現金')
    a.tap('#quick-entry button[type=submit]')
    expect(a.q('#quick-result [data-quick-review="n"]')).to_have_value('拉麵')
    expect(a.q('#quick-result [data-quick-review="amt"]')).to_have_value('480')
    expect(a.q('#quick-review-account')).to_have_value('a')
    expect(a.q('#quick-review-cat')).to_have_value('飲食\x01晚餐')
    expect(a.q('#quick-result .quick-source')).to_have_text('依記帳時間建議')
    category = '#quick-result [data-choice="quick-category"]'
    picker = '#account-picker'
    option = picker+' button[data-option]'
    expect(a.q(category)).to_contain_text('飲食 / 晚餐')
    # While a numeric field has focus, the first tap opens the chooser.
    a.q('#quick-result [data-quick-review="amt"]').focus()
    a.tap(category)
    expect(a.q(picker+'[open] h2')).to_have_text('選擇分類')
    expect(a.q(option+'[aria-pressed="true"] .account-choice-name')).to_have_text('飲食 / 晚餐')
    a.q(option).filter(has_text=re.compile(r'^飲食 / 午餐$')).tap()
    expect(a.q(picker)).to_have_count(0)
    expect(a.q(category)).to_be_focused()
    expect(a.q(category)).to_contain_text('飲食 / 午餐')
    expect(a.q('#quick-review-account')).to_have_value('a')
    a.tap(category)
    a.tap(picker+' [data-act="account-picker-close"]')
    expect(a.q(picker)).to_have_count(0)
    expect(a.q('#quick-review-cat')).to_have_value('飲食\x01午餐')
    if os.environ.get('LEDGER_QUICK_CATEGORY_SCREENSHOT'):
        a.page.screenshot(path=os.environ['LEDGER_QUICK_CATEGORY_SCREENSHOT'],animations='disabled')
    a.tap('[data-act="quick-save"]')
    expect(a.q('#sheet')).to_have_count(0)
    assert a.page.evaluate("D.live.filter(r=>r.n==='拉麵'&&r.m===-480&&r.a==='a'&&r.s==='午餐').length===1")
    a.mark('一按辨識、一按開分類、點選後即生效；取消不變更且只儲存一筆')


def quick_recognizes_food_shop(a):
    a.view('home')
    a.open_add()
    a.page.evaluate("EF.tm='19:40'")
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('繼光香香雞160測試現金')
    a.tap('#quick-entry button[type=submit]')
    expect(a.q('#quick-result [data-quick-review="n"]')).to_have_value('繼光香香雞')
    expect(a.q('#quick-result [data-quick-review="amt"]')).to_have_value('160')
    expect(a.q('#quick-review-account')).to_have_value('a')
    expect(a.q('#quick-review-cat')).to_have_value('飲食\x01晚餐')
    expect(a.q('#quick-result dl > div').filter(has=a.q('dt').get_by_text('商家',exact=True)).locator('dd')).to_have_text('繼光香香雞')
    expect(a.q('#quick-result .quick-source')).to_have_text('依餐飲商家與記帳時間建議')
    a.tap('[data-act="quick-save"]')
    expect(a.q('#sheet')).to_have_count(0)
    assert a.page.evaluate("""D.live.filter(r=>r.n==='繼光香香雞'&&r.sh==='繼光香香雞'&&
      r.m===-160&&r.a==='a'&&r.c==='飲食'&&r.s==='晚餐').length===1""")
    a.mark('餐飲品牌同時帶入商家和餐別，核對後只儲存一筆')


def quick_prefills_closest_category(a):
    a.view('home')
    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('桌上文具盒79')
    submit = '#quick-entry button[type=submit]'
    a.tap(submit)
    expect(a.q('#quick-review-cat')).to_have_value('學習\x01文具')
    expect(a.q('#quick-result .quick-source')).to_contain_text('建議分類')
    expect(a.q('#quick-review-account')).to_have_value('')
    save = '[data-act="quick-save"]'
    expect(a.q(save)).to_be_disabled()
    a.q('#quick-input').fill('名目不明79測試現金')
    a.tap(submit)
    expect(a.q('#quick-review-cat')).to_have_value('其他\x01其他')
    expect(a.q('#quick-result .quick-source')).to_contain_text('暫用其他')
    expect(a.q('#quick-review-account')).to_have_value('a')
    a.tap('#quick-result [data-choice="quick-category"]')
    a.q('#account-picker button[data-option]').filter(has_text=re.compile(r'^購物 / 服飾$')).tap()
    expect(a.q('#quick-review-cat')).to_have_value('購物\x01服飾')
    expect(a.q('#quick-result .quick-source')).to_have_text('已手動選擇')
    a.tap(save)
    expect(a.q('#sheet')).to_have_count(0)
    assert a.page.evaluate("""D.live.filter(r=>r.n==='名目不明'&&r.m===-79&&r.a==='a'&&
      r.c==='購物'&&r.s==='服飾').length===1""")
    a.mark('預選最接近分類，缺帳戶不猜，低把握暫放其他並可重選')


def bright_report_ring(a):
    a.page.evaluate("""()=>{
      const sample=S.byId.get('單筆');
      S.recs=[
        ...[['投資',3698],['飲食',596],['居家',421],['娛樂',155]].map(([c,m],i)=>
          ({...sample,id:'sample-circle'+i,c,s:'',m:-m,n:'圖表測試',o:i}))
      ];
      S.byId=new Map(S.recs.map(r=>[r.id,r]));
      recompute();Object.assign(S.stat,{kind:'exp',mode:'W',dim:'cat',tab:'cat',anchor:TODAY(),drill:null});render();
    }""")
    a.view('stats')
    svg=a.q('.stat-distribution svg.spread-donut')
    expect(svg.locator('.dct')).to_have_text('4,870')
    screenshot=os.getenv('LEDGER_BRIGHT_RING_SCREENSHOT')
    if screenshot:
        a.open_legend()
        a.q('#main').screenshot(path=screenshot,animations='disabled')
    expect(svg).to_have_class(re.compile('report-ring'))
    expect(svg.locator('.dl[data-l]')).not_to_have_count(0)
    expect(svg.locator('.ring-percent')).not_to_have_count(0)
    assert svg.evaluate("""svg=>{
      const vb=svg.viewBox.baseVal;
      const labels=[...svg.querySelectorAll('text[data-l], text[data-pct-for]')];
      const boxes=labels.map(t=>t.getBBox());
      const overlap=boxes.some((b,i)=>boxes.slice(i+1).some(c=>b.x<c.x+c.width&&c.x<b.x+b.width&&b.y<c.y+c.height&&c.y<b.y+b.height));
      return !overlap && boxes.every(b=>b.x>=0&&b.y>=0&&b.x+b.width<=vb.width&&b.y+b.height<=vb.height) &&
        +svg.querySelector('.donut-rim').getAttribute('r')>60 &&
        [...svg.querySelectorAll('circle.dh')].every(e=>e.style.getPropertyValue('--seg').includes('--stat-c'));
    }""")
    a.open_legend()
    a.tap('.stat-distribution .lgdet [data-act="stat-drill"][data-v="投資"]')
    expect(a.q('#main h1')).to_have_text('投資')
    a.tap('#main .top [data-act="back"]')
    expect(a.q('#main h1')).to_have_text('報表')
    a.page.evaluate("S.settings.theme='dark';applyTheme();render()")
    assert a.q('.stat-distribution .report-ring .dh').first.evaluate("el=>el.style.getPropertyValue('--seg').startsWith('var(--c')")
    a.mark('圓環總額、環內外標籤均無重疊；下鑽返回、深色圖例維持可用')


def home_calendar_controls(a):
    selected = a.page.evaluate("""()=>{
      const current=TODAY(), past=addDays(current,-1), sample=S.recs[0];
      S.recs.push({...sample,id:'sample-calendar-exp',dt:past,m:-105},
        {...sample,id:'sample-calendar-inc',t:'收入',dt:current,m:950});
      S.byId=new Map(S.recs.map(r=>[r.id,r]));recompute();setDay(current);
      S.calCol=false;render();return {current,past};
    }""")
    current,past=selected['current'],selected['past']
    expect(a.q(f'#cal [data-d="{current}"]')).to_have_attribute('aria-pressed','true')
    for theme in ('light','dark'):
        a.page.evaluate("(theme)=>{S.settings.theme=theme;applyTheme();render()}",theme)
        for day in (current,past):
            control=a.q(f'#cal [data-d="{day}"]')
            expect(control).to_have_class(re.compile(r'\bh\b'))
            assert control.locator('span').evaluate("el=>getComputedStyle(el).backgroundColor")=='rgba(0, 0, 0, 0)'
        assert not a.q('#cal .hp,#cal .hn').count()
    a.tap(f'#cal [data-d="{past}"]')
    expect(a.q(f'#cal [data-d="{past}"]')).to_have_attribute('aria-pressed','true')
    a.tap('[data-act="bigcal"]')
    a.tap('[data-act="bigcal-nav"][data-d="-1"]')
    a.tap('[data-act="bigcal-nav"][data-d="-1"]')
    expect(a.q('#bigcal .bc-month')).not_to_have_text(f'{current[:4]} 年 {int(current[5:7])} 月')
    assert a.q('#bigcal .bc-month').evaluate('el=>el.offsetHeight')>=44
    a.tap('#bigcal .bc-month')
    expect(a.q('#bigcal .bc-month')).to_have_text(f'{current[:4]} 年 {int(current[5:7])} 月')
    expect(a.q('#bigcal .bc-month')).to_be_focused()
    expect(a.q('#bigcal .bc-cell.td')).to_have_count(1)
    assert a.q('#bigcal .bc-cell.pos').count() > 0
    a.tap('#bigcal .bc-month')
    a.tap('[data-act="bigcal-close"]')
    expect(a.q('#bigcal')).to_have_count(0)
    expect(a.q(f'#cal [data-d="{past}"]')).to_have_attribute('aria-pressed','true')
    a.mark('首頁日期不再依結餘上色；橫向月曆一點回當月，仍保留明細日期')


def subcategory_batch_move(a):
    a.page.evaluate("""()=>{
      const from='測試來源', to='測試目的地', ss=['樣本甲','樣本乙','樣本丙'];
      S.cats.exp=[...S.cats.exp,{n:from,ci:1,subs:ss},{n:to,ci:2,subs:['既有']},{n:'同名阻擋',ci:3,subs:[ss[0]]}];
      S.cats.inc=[...S.cats.inc,{n:from,ci:1,subs:[ss[0]]},{n:'只有收入',ci:2,subs:[]}];
      const f={...blankForm('exp'),c:from,s:ss[0],amt:'123'};
      const old=S.recs[0], mk=(id,s,m)=>({...old,id,c:from,s,m,g:'fixture-batch'});
      S.recs.push(mk('分類甲',ss[0],-123),mk('分類乙',ss[1],-456),mk('分類丙',ss[2],-10),
        {...mk('收入同名',ss[0],130),t:'收入',g:''});
      S.byId=new Map(S.recs.map(r=>[r.id,r]));
      S.rules.push({id:'test-category-rule',fs:{...f,splits:[{c:from,s:ss[1],amt:'456'}]},on:0});
      S.tpls=[{id:'test-category-tpl',fs:f}];
      S.settings.icons={...S.settings.icons,[from+'|'+ss[0]]:'🐠'};
      S.settings.pend=[{id:'test-category-pend',fs:f}];
      S.catTab='exp';recompute();render();
    }""")
    a.view('more')
    a.tap('[data-act="push"][data-p="cats"]')
    a.tap('[data-act="cat-open"][aria-label="測試來源 的子類別"]')
    first='.catsub .subrow[data-sn="樣本甲"]'
    second='.catsub .subrow[data-sn="樣本乙"]'
    a.tap(first)
    expect(a.q('#sheet [data-act="cat-sub-move-one"]')).to_be_visible()
    a.close()
    a.hold(first, first+'[aria-pressed="true"]')
    expect(a.q('#sheet')).to_have_count(0)
    a.tap(second)
    expect(a.q('.catsub-move-bar [role="status"]')).to_have_text('已選 2 個')
    a.tap('[data-act="cat-sub-move"]')
    assert a.q('#cat-sub-target option[value="同名阻擋"]').evaluate("el=>el.disabled")
    expect(a.q('#cat-sub-target option[value="只有收入"]')).to_have_count(0)
    expect(a.q('#sheet')).to_contain_text('這 2 筆相關記錄')
    a.close()
    expect(a.q(first)).to_have_attribute('aria-pressed','true')
    a.tap('[data-act="cat-sub-move"]')
    a.q('#cat-sub-target').select_option('測試目的地')
    a.page.evaluate("""()=>{window.__catDBRun=DB.run;DB.run=function(stores,fn){
      if(stores.includes('rec')&&stores.includes('kv'))return window.__catDBRun.call(this,stores,tx=>{fn(tx);tx.abort()});
      return window.__catDBRun.call(this,stores,fn);
    }}""")
    a.tap('#cat-sub-move-confirm')
    expect(a.q('#toast')).to_contain_text('沒有移動任何項目')
    assert a.page.evaluate("S.byId.get('分類甲').c==='測試來源'&&S.cats.exp.find(c=>c.n==='測試來源').subs.length===3")
    a.page.evaluate('()=>{DB.run=window.__catDBRun}')
    assert a.page.evaluate("async()=>!(await DB.load()).recs.some(r=>r.id==='分類甲'&&r.c==='測試目的地')")
    a.tap('#cat-sub-move-confirm')
    expect(a.q('#sheet')).to_have_count(0)
    expect(a.q(first)).to_have_count(0)
    expect(a.q(second)).to_have_count(0)
    expect(a.q('.catsub .subrow[data-sn="樣本丙"]')).to_be_visible()
    assert a.page.evaluate("""async()=>{
      const a=S.byId.get('分類甲'),b=S.byId.get('分類乙'),c=S.byId.get('分類丙');
      const state=await DB.load(),saved=state.recs.find(r=>r.id==='分類甲');
      const cats=state.kv.cats;
      return a.c==='測試目的地'&&b.c===a.c&&c.c==='測試來源'&&a.m===-123&&b.m===-456&&
        a.g===b.g&&a.a===b.a&&a.dt===b.dt&&S.byId.get('收入同名').c===c.c&&
        S.rules.find(r=>r.id==='test-category-rule').fs.splits[0].c===a.c&&
        S.tpls[0].fs.c===a.c&&S.settings.pend[0].fs.c===a.c&&
        S.settings.icons['測試目的地|樣本甲']==='🐠'&&S.settings.icons['測試來源|樣本甲']==='🐠'&&
        saved?.c===a.c&&cats.exp.find(c=>c.n===a.c).subs.join(',')==='既有,樣本甲,樣本乙';
    }""")
    a.tap('#main .top [data-act="back"]')
    a.tap('[data-act="cat-open"][aria-label="測試目的地 的子類別"]')
    expect(a.q(first)).to_be_visible()
    expect(a.q(second)).to_be_visible()
    a.mark('長按多選、取消、同名保護與失敗回復；移動後保留交易欄位並更新相關設定')


def stats_first_screen(a):
    a.view('stats')
    a.visible('.stat-first-screen .spread-donut')
    # 2026-12-08 使用者回報圓環和「明細」中間空一大塊：首屏不再硬撐滿到底部選單，各模式間距都要貼近。
    gaps=a.page.evaluate("""()=>{
      const out=[];
      for(const kind of ['exp','inc'])for(const mode of ['D','W','M','Q','Y'])for(const dim of ['cat','shop','acct']){
        Object.assign(S.stat,{kind,mode,dim,drill:null});render();
        const card=document.querySelector('.stat-first-screen');if(!card)continue;
        const svg=card.querySelector('svg.spread-donut'),sum=card.querySelector('.lgdet summary');if(!svg||!sum)continue;
        const nav=document.querySelector('.tabbar').getBoundingClientRect().top;
        const g=sum.getBoundingClientRect().top-svg.getBoundingClientRect().bottom;
        out.push([kind,mode,dim,Math.round(g),Math.round(nav-card.getBoundingClientRect().bottom)]);
      }
      Object.assign(S.stat,{kind:'exp',mode:'M',dim:'cat',drill:null});render();
      return out;
    }""")
    assert gaps and all(g[3]<=24 for g in gaps),gaps
    if os.environ.get('LEDGER_DEBUG'):print(gaps)
    a.open_legend()
    a.tap('.lgdet summary')
    expect(a.q('.lgdet[open]')).to_have_count(0)
    a.mark('統計首屏：圓環與明細之間沒有大片空白（%d 種模式）'%len(gaps))


def editor_single_save_with_storage_delay(a):
    page=a.page
    a.view('home')
    a.open_add()
    a.tap('[data-act="ef-cat"][data-c="飲食"]')
    a.tap('[data-act="ef-sub"][data-s="午餐"]')
    a.dismiss_calculator()
    page.evaluate("""()=>{
      window.releaseWrite=null;window.delayWrites=0;window.failWrite=false;
      window.originalWrite=DB.putRecs;
      DB.putRecs=function(rows){
        ++delayWrites;
        if(failWrite)return Promise.reject(new Error('fixture write denied'));
        return new Promise(resolve=>window.releaseWrite=resolve).then(()=>originalWrite.call(DB,rows));
      };
      EF.n='測試單次儲存';EF.amt='175';EF.a='a';renderEditor();
    }""")
    primary='#sheet.ed [data-act="ef-save"]:not([data-again])'
    a.tap(primary)
    page.wait_for_function('delayWrites===1 && !!releaseWrite',timeout=4000)
    expect(a.q(primary)).to_be_disabled()
    expect(a.q(primary)).to_have_text('儲存中…')
    page.evaluate("""()=>{
      ACT['ef-save']({dataset:{again:'1'}});
      ACT['close-sheet']();
    }""")
    page.keyboard.press('Escape')
    expect(a.q('#sheet.ed')).to_be_visible()
    page.evaluate('releaseWrite()')
    expect(a.q('#sheet.ed')).to_have_count(0)
    page.evaluate('recordWrites')
    result=page.evaluate("""async()=>{
      const d=await DB.load();
      return [delayWrites,d.recs.filter(r=>r.n==='測試單次儲存').length];
    }""")
    assert result==[1,1],result

    a.tap('#main .row[data-id="單筆"]')
    a.q('#f-n').fill('保留未儲存的修改')
    page.evaluate('()=>{failWrite=true}')
    a.tap(primary)
    expect(a.q('.editor-save-error')).to_contain_text('內容已保留')
    expect(a.q('#f-n')).to_have_value('保留未儲存的修改')
    expect(a.q(primary)).to_be_enabled()
    assert page.evaluate("S.byId.get('單筆').n")!='保留未儲存的修改'
    page.evaluate('()=>{DB.putRecs=originalWrite}')
    a.tap(primary)
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert page.evaluate("S.byId.get('單筆').n")=='保留未儲存的修改'

    a.open_add()
    a.tap('[data-act="quick-mode"][data-k="ai"]')
    a.q('#quick-input').fill('午餐炒飯 130 測試現金')
    a.q('#quick-input').press('Enter')
    page.evaluate("""()=>{DB.putRecs=function(){return Promise.reject(new Error('fixture write denied'))}}""")
    a.tap('[data-act="quick-save"]')
    expect(a.q('.editor-save-error')).to_contain_text('內容已保留')
    expect(a.q('#quick-input')).to_have_value('午餐炒飯 130 測試現金')
    expect(a.q('[data-act="quick-save"]')).to_be_enabled()
    page.evaluate('()=>{DB.putRecs=originalWrite}')
    a.tap('[data-act="quick-save"]')
    expect(a.q('#sheet.ed')).to_have_count(0)
    assert page.evaluate("S.recs.filter(r=>r.m===-130).length")==1
    a.mark('延遲儲存不重複，一般編輯與 AI 儲存失敗保留內容')


def yellow_transfer_consistency(a):
    page=a.page
    page.evaluate("""()=>{
      const seed=S.byId.get('單筆'),dt=TODAY(),pair='audited-transfer';
      const out={...seed,id:'yt-out',t:'轉出',c:'轉帳',s:'',n:'測試轉出',k:pair,m:-321,a:'a',dt,sh:'',p:''};
      const into={...out,id:'yt-in',t:'轉入',a:'b',m:321};
      S.recs.push(out,into);S.byId.set(out.id,out);S.byId.set(into.id,into);
      const future=blankForm('tr');Object.assign(future,{a:'a',a2:'b',amt:'321',n:'測試週期轉帳'});
      S.rules.push({id:'future-transfer',on:1,name:'測試週期轉帳',fs:future,fq:'M',iv:1,start:addDays(dt,2),done:0});
      recompute();render();
    }""")
    a.view('home')
    row=a.q('#main [data-id="yt-out"]')
    expect(row.locator('.transfer-tone')).to_contain_text('321')
    assert row.locator('.hb').evaluate("e=>e.style.getPropertyValue('--bc')")=='var(--transfer-fill)'
    expect(a.q('#main [data-id="單筆"] .transfer-tone')).to_have_count(0)
    a.view('search')
    a.q('#sq').fill('測試轉出')
    expect(a.q('#sres [data-id="yt-out"] .transfer-tone')).to_contain_text('321')
    a.view('acct','a')
    expect(a.q('.pbr[data-id="yt-out"] .transfer-tone')).to_contain_text('-321')
    a.view('acct','b')
    expect(a.q('.pbr[data-id="yt-in"] .transfer-tone')).to_contain_text('+321')
    a.view('rules')
    expect(a.q('#main .transfer-tone').filter(has_text='321').first).to_be_visible()
    a.view('home')
    a.tap('#main [data-id="yt-out"]')
    expect(a.q('[data-act="ef-kind"][data-k="tr"]')).to_have_class(re.compile('on'))
    css=a.q('#f-amt').evaluate('e=>getComputedStyle(e).color')
    page.evaluate("document.documentElement.dataset.app='dark'")
    dark=a.q('#f-amt').evaluate('e=>getComputedStyle(e).color')
    assert css=='rgb(134, 104, 0)' and dark=='rgb(255, 228, 117)',(css,dark)
    a.close()
    a.mark('首頁、搜尋、兩邊帳戶、週期和表單使用同一轉帳黃色，深淺色不混入收支')


def run():
    browser_name = os.environ.get('LEDGER_BROWSER', 'chromium')
    failed = []
    with sync_playwright() as playwright:
        options = {'args':['--no-sandbox']} if browser_name=='chromium' else {}
        if browser_name=='chromium' and os.environ.get('LEDGER_CHROMIUM'):
            options['executable_path'] = os.environ['LEDGER_CHROMIUM']
        browser = getattr(playwright,browser_name).launch(**options)
        width, height = 402, 812
        journeys=[records,search,management,imports,navigation_and_budget,dates,transfer_accounts,yellow_transfer_consistency,stats_charts,distribution_and_periods,all_pages,split_item_menu,stats_editor_return,stats_multi_select,search_multi_select,backup_text_layout,installment_editor_date_scope,quick_text_entry,stable_bottom_navigation,quick_colloquial_payment,quick_context_and_fuzzy_choices,quick_review_save_without_form,atomic_backup_and_remote_storage,record_editor_keeps_location,design_audit_polish,flow_position_and_reading,latest_save_cloud_receipt,editor_single_save_with_storage_delay,account_chart_values,quick_payment_clause,quick_account_one_tap,multi_merchant_title,home_project_count_label,compact_stat_summary,full_group_detail_labels,quick_category_first_tap,quick_recognizes_food_shop,quick_prefills_closest_category,bright_report_ring,stats_first_screen,home_calendar_controls,subcategory_batch_move]
        only=set(filter(None,os.environ.get('LEDGER_ONLY','').split(',')))  # 只跑指定旅程：LEDGER_ONLY=a,b
        for journey in [j for j in journeys if not only or j.__name__ in only]:
            context = browser.new_context(
                viewport={'width':width,'height':height}, has_touch=True,
                is_mobile=True, device_scale_factor=3, service_workers='block')
            context.add_init_script('window.__ARTIFACT__=true')
            context.route('**/*',lambda r: r.fulfill(
                body=SOURCE, content_type='text/html') if r.request.url==URL else r.abort())
            page = context.new_page()
            page.set_default_timeout(3500)
            errors = []
            page.on('pageerror',lambda err:errors.append(str(err)))
            ledger = Ledger(page)
            try:
                page.goto(URL)
                page.wait_for_function('S.ready')
                page.evaluate(FIXTURE)
                journey(ledger)
                assert not errors,errors
                print(width, height, journey.__name__,len(ledger.completed), '通過',flush=True)
            except Exception as error:
                failed.append((width,journey.__name__))
                traceback.print_exc()
                print(width, height, journey.__name__,ledger.completed,errors,error,flush=True)
            finally:
                context.close()
        browser.close()
    assert not failed,failed


if __name__=='__main__':
    run()
