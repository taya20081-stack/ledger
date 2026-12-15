"""Exercise cold start and foreground recovery with a synthetic cloud, never live data."""
import os
import time
from browser_ux import SOURCE, URL, expect, sync_playwright

GATE = """
const originalRunRules=runRules;
runRules=()=>window.bootGate.then(()=>originalRunRules());
boot();
"""
FAKE = """
window.bootGate=new Promise(resolve=>window.finishLocal=resolve);
window.testTransport={auth:0,listen:0,reads:0,legacy:0};
const transport=window.testTransport;
const snap=(docs=[])=>({docs,empty:docs.length===0,metadata:{fromCache:false},
  docChanges:()=>docs.map(doc=>({type:'added',doc}))});
const account={id:'test-account',name:'測試帳戶',grp:'現金',cur:'TWD',init:0};
const month=(name,id)=>({exists:true,metadata:{fromCache:false,hasPendingWrites:false},
  data:()=>({r:{[id]:JSON.stringify({id,t:'支出',n:name,m:-17,u:8,a:account.id,dt:TODAY(),tm:'08:00',c:'飲食',s:'早餐'})}})});
const readySet=()=>Promise.resolve();
const base={collection(key){
  if(key==='kv')return {
    onSnapshot(cb){queueMicrotask(()=>cb(snap([{id:'accts',metadata:{hasPendingWrites:false},data:()=>({j:JSON.stringify([account]),u:1})}])));return ()=>{}},
    doc(){return {set:readySet}},get:async()=>snap()
  };
  if(key==='inbox')return {onSnapshot(opts,cb){queueMicrotask(()=>cb(snap()));return ()=>{}},get:async()=>snap()};
  if(key==='months')return {get:async()=>{transport.legacy++;return []}};
  if(key==='mon')return {
    onSnapshot(opts,cb){transport.listen++;queueMicrotask(()=>cb(snap([month('冷啟動測試','cold')])));return ()=>{}},
    doc(){return {get(){
      if(++transport.reads===1)return new Promise(resolve=>window.lateRead=()=>resolve(month('不應顯示','late')));
      return Promise.resolve(month('回前景測試','wake'));
    }}}
  };
  return {doc:()=>({set:readySet}),get:async()=>snap()};
}};
const firestore={settings(){},batch(){return {set(){},commit:readySet}},collection(){return {doc:()=>base}}};
window.firebase={apps:[{}],app:()=>({}),firestore:()=>firestore,
  auth:()=>({onAuthStateChanged(cb){transport.auth++;queueMicrotask(()=>cb({uid:'synthetic-user'}));}})};
window.firebase.firestore.FieldValue={serverTimestamp:()=>1};
localStorage.setItem('fsCleared','2');
"""
source = SOURCE.replace('\nboot();', '\n' + GATE, 1)
assert source != SOURCE
with sync_playwright() as p:
    engine = os.getenv('LEDGER_BROWSER', 'chromium')
    opts = {'executable_path': os.environ['LEDGER_CHROMIUM'], 'args': ['--no-sandbox']} if engine == 'chromium' and os.getenv('LEDGER_CHROMIUM') else {}
    browser = getattr(p, engine).launch(**opts)
    ctx = browser.new_context(viewport={'width': 402, 'height': 812}, has_touch=True,
                              timezone_id='Asia/Taipei', locale='zh-TW', service_workers='block')
    ctx.add_init_script(FAKE)
    def route(r):
        if r.request.url == URL:
            r.fulfill(body=source, content_type='text/html')
        elif r.request.url.startswith('https://www.gstatic.com/firebasejs/'):
            r.fulfill(body='', content_type='application/javascript')
        else:
            r.abort()
    ctx.route('**/*', route)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(URL)
    page.wait_for_function('window.testTransport.auth===1 && window.testTransport.legacy===1')
    assert page.evaluate('window.testTransport.listen') == 0
    page.evaluate('window.finishLocal()')
    expect(page.locator('#main')).to_contain_text('冷啟動測試')
    assert page.evaluate("performance.getEntriesByName('ledger:sync:auth-ready')[0].startTime < performance.getEntriesByName('ledger:sync:cold-listen')[0].startTime")
    start = time.monotonic()
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    expect(page.locator('#main')).to_contain_text('$34', timeout=9000)
    assert page.evaluate("S.byId.get('wake').n==='回前景測試'")
    elapsed = time.monotonic() - start
    assert page.evaluate("window.testTransport.reads===2 && window.testTransport.listen===1")
    page.evaluate("window.lateRead()")
    assert page.evaluate("!S.byId.has('late') && D.live.filter(r=>r.id==='wake').length===1")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    assert not errors, errors
    print(f'PASS ({engine}, 402×812): auth before local work completes; one retry displays row in {elapsed:.2f}s; late reply ignored')
