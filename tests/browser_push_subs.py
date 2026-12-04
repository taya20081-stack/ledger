"""Touch test of subscription pruning with fake Web Push and Firestore."""
import os
from browser_ux import FIXTURE, SOURCE, URL, Ledger, expect, sync_playwright


with sync_playwright() as pw:
    options = {'args': ['--no-sandbox']}
    if os.environ.get('LEDGER_CHROMIUM'):
        options['executable_path'] = os.environ['LEDGER_CHROMIUM']
    browser = pw.chromium.launch(**options)
    context = browser.new_context(viewport={'width': 402, 'height': 812}, has_touch=True,
                                  is_mobile=True, device_scale_factor=3, service_workers='block')
    context.add_init_script('window.__ARTIFACT__=true')
    context.route('**/*', lambda r: r.fulfill(body=SOURCE, content_type='text/html') if r.request.url == URL else r.abort())
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.goto(URL)
    page.wait_for_function('S.ready')
    page.evaluate(FIXTURE)
    page.evaluate("""()=>{
      const keys={p256dh:'mock-p256',auth:'mock-auth'};
      const row=id=>({endpoint:'https://push.example/'+id,keys,k:VAPID_KID});
      const sub=id=>({...row(id),options:{applicationServerKey:b64u(VAPID_PUB).buffer},
         expirationTime:null,toJSON:()=>row(id),async unsubscribe(){fixture.current=null;return true}});
      const fixture=window._mockPush={current:sub('initial-current'),
        remote:{subs:JSON.stringify([row('initial-current'),row('old')]),items:'[]'},rejected:false};
      const snapshot=()=>({exists:true,data:()=>fixture.remote});
      const reg={pushManager:{getSubscription:async()=>fixture.current,subscribe:async()=>fixture.current=sub('new-current')}};
      Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve(reg),getRegistration:async()=>reg}});
      Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'granted',requestPermission:async()=> 'granted'}});
      Object.assign(Cloud,{user:{uid:'fake-owner'},online:true,pushKV:()=>{},base:()=>({collection:()=>({doc:()=>({get:async()=>snapshot()})})}),
        db:{runTransaction:async fn=>{const sets=[];const out=await fn({get:async()=>snapshot(),set:(_ref,d)=>sets.push(d)});
          if(fixture.rejected)throw Error('mock rejection');for(const s of sets)Object.assign(fixture.remote,s);return out}}});
      S.settings.pushSubs=JSON.parse(fixture.remote.subs);
    }""")
    ledger = Ledger(page)
    ledger.view('notify')
    assert page.get_by_text('立即更新排程', exact=True).count() == 0
    expect(page.get_by_text('已開啟', exact=True)).to_be_visible()
    expect(page.get_by_text('已登記 2 筆推播訂閱', exact=False)).to_be_visible()
    ledger.tap('[data-act="ntf-off"]')
    expect(page.get_by_text('尚未開啟', exact=True)).to_be_visible()
    page.wait_for_function("""JSON.parse(_mockPush.remote.subs).map(s=>s.endpoint).join() === 'https://push.example/old'""")
    ledger.tap('[data-act="ntf-on"]')
    page.wait_for_function("""JSON.parse(_mockPush.remote.subs).length===2 && _mockPush.current?.endpoint.endsWith('/new-current')""")
    page.evaluate('_mockPush.rejected=true')
    ledger.tap('[data-act="ntf-keep"]')
    expect(page.get_by_text('尚未確認只保留這台', exact=False)).to_be_visible()
    assert page.evaluate('JSON.parse(_mockPush.remote.subs).length') == 2
    page.evaluate('_mockPush.rejected=false')
    ledger.tap('[data-act="ntf-keep"]')
    expect(page.get_by_text('已開啟', exact=True)).to_be_visible()
    expect(page.get_by_text('已登記 1 筆推播訂閱', exact=False)).to_be_visible()
    assert page.evaluate("""_mockPush.remote.only && JSON.parse(_mockPush.remote.subs)[0].endpoint.endsWith('/new-current')""")
    if os.environ.get('LEDGER_PUSH_SCREENSHOT'):
        page.screenshot(path=os.environ['LEDGER_PUSH_SCREENSHOT'])
    ledger.mark('只保留目前訂閱；立即更新排程按鈕移除')
    assert not errors, errors
    print('402×812 推播裝置：關閉、重新開啟、雲端拒絕後重試、只保留這台及版面均通過')
    browser.close()
