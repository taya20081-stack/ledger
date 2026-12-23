from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import shutil
import tempfile
from threading import Thread
from playwright.sync_api import sync_playwright

root = Path.cwd()
with tempfile.TemporaryDirectory() as target:
    path = Path(target)
    for name in ('manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'jsQR.js'):
        shutil.copyfile(root / name, path / name)
    shutil.copytree(root / 'bank-icons', path / 'bank-icons')  # sw.js 預先快取清單需要
    # 舊版＝把目前版本號換成假的舊號，不依賴 git 歷史裡的特定 commit
    new = re.search(r"window\.APP_VER='(v[\d.]+)'", (root / 'index.html').read_text(encoding='utf-8'))[1]
    old = 'v0.0.0'
    for name in ('index.html', 'sw.js'):
        source = (root / name).read_text(encoding='utf-8')
        marker = f"window.APP_VER='{new}'" if name == 'index.html' else f"passbook-ledger-{new}"
        assert source.count(marker) == 1, (name, marker)
        (path / name).write_text(source.replace(marker, marker.replace(new, old)), encoding='utf-8')

    class Quiet(SimpleHTTPRequestHandler):
        def end_headers(self):
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'")
            super().end_headers()

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=target))
    Thread(target=server.serve_forever, daemon=True).start()
    url = f'http://127.0.0.1:{server.server_port}/'
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.getenv('LEDGER_CHROMIUM', '/usr/bin/chromium'), args=['--no-sandbox'])
            ctx = browser.new_context()
            ctx.add_init_script('window.__ARTIFACT__=true')
            page = ctx.new_page()
            page.goto(url)
            page.wait_for_function(f"window.APP_VER==='{old}'&&S.ready&&navigator.serviceWorker.controller")
            page.wait_for_timeout(600)
            page.wait_for_function(f"window.APP_VER==='{old}'&&S.ready")
            page.evaluate("""async()=>{
                await DB.putRecs([{id:'mock-local',dt:'2026-01-10',n:'測試資料',m:10}]);
                await caches.open('other-app-test');
            }""")
            for name in ('index.html', 'sw.js'):
                shutil.copyfile(root / name, path / name)
            try:
                page.evaluate('async()=>(await navigator.serviceWorker.ready).update()')
            except Exception as e:
                if 'execution context was destroyed' not in str(e).lower():
                    raise
            page.wait_for_function(f"window.APP_VER==='{new}'&&S.ready", timeout=30000)
            result = page.evaluate("""async()=>{
                const original=DB.putRecs;
                DB.putRecs=function(rows){
                  return this.run(['rec'],t=>{t.objectStore('rec').put(rows[0]);t.abort()});
                };
                let rejected;
                try{await mutate([{...S.byId.get('mock-local'),m:99}])}
                catch(e){rejected=e instanceof LocalWriteError}
                DB.putRecs=original;
                return {
                    rejected,
                    stored:(await DB.load()).recs.find(r=>r.id==='mock-local')?.m,
                    memory:S.byId.get('mock-local')?.m,
                    caches:await caches.keys()
                };
            }""")
            assert result['rejected'] and result['stored']==result['memory']==10, result
            assert f'passbook-ledger-{new}' in result['caches'], result
            assert f'passbook-ledger-{old}' not in result['caches'], result
            assert 'other-app-test' in result['caches'], result
            browser.close()
            print(f'Chromium：{old} → {new} 快取切換，保留 IndexedDB 與其他 Cache，真實寫入中止測試通過')
    finally:
        server.shutdown()
