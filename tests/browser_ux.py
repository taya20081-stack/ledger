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
  Object.assign(S.stat,{kind:'exp',mode:'M',anchor:TODAY(),dim:'cat',drill:null});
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

    def action(self, name, **data):
        """Use the rendered control where available, including for gestures in the desktop engine."""
        selector = f'[data-act="{name}"]' + ''.join(f'[data-{key}="{value}"]' for key, value in data.items())
        control = self.q(selector).first
        if control.is_visible():
            control.tap(timeout=2500)
            return
        self.page.evaluate("([name,data])=>{ACT[name]({dataset:data})}", [name, data])

    def view(self, name, record_id=''):
        if name in ('home', 'accts', 'stats', 'more'):
            self.tap(f'.tab[data-v="{name}"]')
        else:
            self.action('push', p=name, **({'id':record_id} if record_id else {}))
        self.visible('#main h1')

    def modal(self, name, text, **data):
        self.action(name, **data)
        expect(self.q('#sheet')).to_have_attribute('aria-label', re.compile(text), timeout=2500)

    def close(self):
        self.tap('#sheet button[data-act="close-sheet"]:visible')
        expect(self.q('#sheet')).to_have_count(0, timeout=2500)

    def cancel(self, selector):
        self.visible(selector)
        self.tap(selector)
        expect(self.q('#sheet')).to_have_count(0, timeout=2500)

    def editor(self, kind='exp'):
        self.tap('.tab[data-act="add"]')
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
    a.modal('home-proj','首頁顯示')
    a.tap('[data-act="home-proj-set"][data-p="測試專案"]')
    expect(a.q('#sheet')).to_have_count(0)
    a.mark('首頁專案篩選')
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
    a.tap('[data-act="stat-drill"][data-v="（未填商家）"]')
    expect(a.q('#main h1')).to_have_text('其他')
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
    expect(a.q('#main h1')).to_have_text('更多')
    swipe(8,160,180)
    expect(a.q('#main h1')).to_have_text('更多')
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
        a.tap(field)
        a.visible('#date-picker [role="dialog"]')
        expect(a.q('#date-picker .cal-wd span')).to_have_count(7)
        expect(a.q('#date-picker .cal-grid .cd')).to_have_count(42)
        assert not a.q('#date-picker .cal-grid .hp,#date-picker .cal-grid .hn').count()
    a.view('home')
    calendar('#day-pick')
    old_month=a.q('#date-picker [data-month-title]').inner_text()
    a.tap('#date-picker [data-month="-1"]')
    expect(a.q('#date-picker [data-month-title]')).not_to_have_text(old_month)
    a.page.keyboard.press('Escape')
    expect(a.q('#date-picker')).to_have_count(0)
    a.view('search')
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
    a.tap('#date-picker .twhd button[data-pick-date="cancel"]')
    expect(a.q('#f-dt')).to_have_value(other)
    calendar('#f-dt')
    a.tap(f'#date-picker .twhd button[data-pick-date="{today}"]')
    expect(a.q('#f-dt-x')).to_contain_text('今天')
    a.visible('#sheet.ed')
    a.close()
    assert not a.q('input[type="date"],input[type="time"]').count()
    a.mark('首頁、搜尋、統計、存錢目標、記帳共用日期選擇器')

def device_check(a):
    a.page.evaluate("""() => {
      Cloud.user={uid:'fixture-owner',email:'fixture@example.test'};
      Cloud.state='ok';Cloud.decided=true;
      Cloud.pollInbox=()=>{};
    }""")
    a.view('cloud')
    a.tap('[data-act="device-ledger-check"]')
    expect(a.q('#device-ledger-check-status')).to_contain_text('等待 ChatGPT 查驗')
    result=a.page.evaluate("""async () => {
      const day=TODAY(),code=deviceLedgerCheck.code,expiry=Date.now()+60000;
      const uid=Cloud.user.uid,encoder=new TextEncoder();
      const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
      Object.assign(LEDGER_SEARCH_VERIFY_KEY,await crypto.subtle.exportKey('jwk',pair.publicKey));
      const key=await crypto.subtle.importKey('raw',new Uint8Array(32),{name:'AES-GCM'},false,['decrypt']);
      const record={...S.byId.get('單筆'),id:'server-only',n:'伺服器交易',u:2};
      let reads=0,writes=0,removed=false,reply,cache=false,marker;
      Cloud.base=()=>({collection:()=>({doc:()=>({get:async options=>{
        if(options.source!=='server')throw Error('查驗必須向伺服器讀取');
        reads++;
        return {metadata:{fromCache:cache},data:()=>({r:{[record.id]:JSON.stringify(record)}})};
      }})})});
      const inboxRef={path:'users/'+uid+'/inbox/'};
      const resultRef={};
      Cloud.db={
        collection:()=>({doc:()=>({collection:()=>({doc:()=>resultRef})})}),
        runTransaction:async apply=>apply({
          get:async ref=>ref===resultRef?{exists:true,data:()=>({})}:{exists:!removed,data:()=>({_ledgerInbox:marker})},
          delete:()=>{removed=true},
          update:(_ref,{chatgptSearchReplies})=>{
            writes++;
            reply=Object.values(chatgptSearchReplies)[0];
            if(!document.querySelector('[data-device-ledger-reference]'))throw Error('尚未顯示查驗結果');
          }
        })
      };
      const run=async (target,name='伺服器交易',valid=true)=>{
        const id='chatgpt_'+'0'.repeat(36);
        const body=JSON.stringify({id,owner:uid,expires:expiry,key:'00'.repeat(32),
          query:{query:'裝置查驗：'+target,from:day,to:day,name}});
        const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,encoder.encode(body));
        if(!valid)new Uint8Array(sig)[0]^=1;
        const doc={id,ref:{...inboxRef,path:inboxRef.path+id},data:()=>({kind:'ledger_search',
          _ledgerInbox:marker,body,sig:ledgerSearchEncode(sig)})};
        processInbox([doc]);await inboxBusy;
        if(!reply)return null;
        const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:ledgerSearchDecode(reply.iv),
          additionalData:encoder.encode(id)},key,ledgerSearchDecode(reply.data));
        return JSON.parse(new TextDecoder().decode(plain));
      };
      const otherCode=(code[0]==='0'?'1':'0')+code.slice(1);
      if(await run(otherCode)||await run(code,'伺服器交易',false)||reads||writes)throw Error('錯誤裝置或簽章');
      marker={state:'processing'};
      if(await run(code)||reads||writes)throw Error('舊版仍在處理');
      marker={state:'completed'};
      cache=true;
      if(await run(code)||writes)throw Error('離線快取無法證明已同步');
      cache=false;
      const found=await run(code);
      if(!removed||found.inbox_status!=='device_displayed'||found.device_check!==code||
          found.total!==1||found.rows[0].name!==record.n)throw Error('裝置回覆不正確');
      const visibleResult=document.querySelector('[data-device-ledger-reference]').innerText;
      removed=false;reply=null;
      const absent=await run(code,'未出現交易');
      if(absent?.inbox_status!=='device_no_match'||absent.total!==0||writes!==2)throw Error('零筆回報錯誤');
      return visibleResult;
    }""")
    assert '伺服器交易' in result
    expect(a.q('#device-ledger-check-status')).to_contain_text('此裝置未找到相符的雲端交易')
    a.mark('指定裝置查驗')

def all_pages(a):
    routes = {
        'home':'', 'accts':'', 'stats':'', 'more':'', 'acct':'a', 'inst':'plan',
        'budget':'', 'projects':'', 'project':'測試專案', 'debts':'', 'debt':'應收款項|測試對象',
        'rules':'', 'tpls':'', 'cats':'', 'rates':'', 'backup':'', 'settings':'', 'search':'',
        'cloud':'', 'applepay':'', 'gold':'', 'market':'', 'fx':'', 'recon':'a',
        'invest':'', 'goals':'', 'notify':'',
    }
    assert set(routes)==set(a.page.evaluate('Object.keys(PAGES)'))
    for name,record_id in routes.items():
        a.view(name,record_id)
        if name not in ('home','accts','stats','more'):
            a.tap('#main header button[data-act="back"]')
        a.mark(f'功能頁：{name}')


def run():
    browser_name = os.environ.get('LEDGER_BROWSER', 'chromium')
    failed = []
    with sync_playwright() as playwright:
        options = {'args':['--no-sandbox']} if browser_name=='chromium' else {}
        if browser_name=='chromium' and os.environ.get('LEDGER_CHROMIUM'):
            options['executable_path'] = os.environ['LEDGER_CHROMIUM']
        browser = getattr(playwright,browser_name).launch(**options)
        for width,height in [(390,797),(402,812)]:
            for journey in [records,search,management,imports,navigation_and_budget,dates,all_pages,device_check]:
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
