const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
function section(start, end) {
  const offset = html.indexOf(start);
  const stop = html.indexOf(end, offset);
  assert.ok(offset >= 0 && stop > offset);
  return html.slice(offset, stop);
}

function fixture(storage = {kv: new Map()}) {
  const rec = new Map();
  const S = {recs: [], byId: new Map(), settings: {}, kvu: {}, rules: [],
    accts: [{id: 'cash', name: '現金', cur: 'TWD'}], tpls: [],
    cats: {exp: [{n:'生活',subs:['舊分類']}], inc: []}};
  const D = {live: [], acct: new Map(S.accts.map(a => [a.id, a]))};
  const Cloud = {user: {uid: 'example-user'}, decided: true,
    writes: [], canSync: true, pushRecs(rows) {this.writes.push(...rows)},
    pushKV(key, value, stamp) {this.writes.push({key, value, stamp})},
    async waitForInboxSync() {return this.canSync}};
  const DB = {
    mem: false, failRec: false, failKV: false,
    async putRecs(rows) {
      if(this.failRec)throw new Error('mock record abort');
      for(const row of rows)rec.set(row.id, structuredClone(row));
    },
    async getKV(key) {return storage.kv.get(key)},
    async putKV(key, value) {
      if(this.failKV)throw new Error('mock KV abort');
      storage.kv.set(key, structuredClone(value));
    },
    async run(stores, callback) {
      const writes = new Map(storage.kv), requests = [];
      const store = {
        get(key) {const request = {result: writes.get(key)};requests.push(request);return request},
        put(value, key) {writes.set(key, structuredClone(value))}
      };
      const records=new Map(rec);
      callback({objectStore: name => name==='rec'?{put:row=>records.set(row.id,structuredClone(row))}:store});
      requests.forEach(r => r.onsuccess());
      if(this.failKV)throw new Error('mock KV abort');
      storage.kv = writes;
      if(stores.includes('rec'))for(const [id,row] of records)rec.set(id,row);
    }
  };
  const context = vm.createContext({
    DB, S, D, Cloud, DEC: {TWD:0,JPY:0,KRW:0}, crypto: require('node:crypto').webcrypto, firebase: {firestore:{FieldValue:{serverTimestamp:()=>0}}}, GOLD_U: {}, CURS:['TWD'], window: {Cloud, addEventListener() {}}, structuredClone, setTimeout, clearTimeout,
    document: {querySelectorAll: () => []}, dayDiff: () => 0, toast() {}, ruleTag: () => '', ensureCats() {}, recompute() {D.live = S.recs.filter(r => !r.x)}, scheduleRender() {},
    spMerge: fs => fs, evalAmt: Number,
    val: r => r.m + (r.f || 0) + (r.d || 0), uid: () => require('node:crypto').randomUUID(), async fixOsGroups() {}, r2: n => n, fmt: String, TODAY: () => '2026-01-01', NOWTM: () => '12:00',
    balAt: () => D.live.reduce((sum,r) => sum + r.m, 0),
    addMonths(date, months) {return '2026-' + String(1 + months).padStart(2, '0') + '-01'}
  });
  vm.runInContext([
    section('class LocalWriteError', 'function rateOf'),
    section('let recordWrites', '/* ================= recurring'),
    section('function amortize(', '/* 子類別改名'),
    section('async function renProj(', 'function ruleName('),
    section('async function renameSub(', '/* ================= record building'),
    section('const OS_RATE=', '/* ===== MOZE'),
    section('function buildRecords0(', 'function recordToForm('),
    section('function holdCodeOf(', 'let _hsT='),
    section('function notifKeys(', 'function monthCashCard('),
    section('const INBOX_SOURCES=', 'function inboxSharedStatus()'),
    section('function gkey(', 'function grpMembers('),
    section('function groupTitleMerchant(', 'function openGroupEditor('),
    'let inboxBusy=Promise.resolve();',
    section('const inboxAwaitingCloud=', 'function processInbox(docs)'),
    section('function inboxReceivePending(', "ACT['copy-uid']")
  ].join('\n'), context);
  return {context, S, D, Cloud, DB, rec, get kv() {return storage.kv},
    run(code) {return vm.runInContext(code, context)}};
}

function command(data, id='example-command') {
  let current={...data};
  const doc = {id, data:()=>current};
  doc.ref = {id:doc.id, path:'users/example-user/inbox/'+doc.id, deletes:0, fail:false, async delete(){
    this.deletes++;
    if(this.fail)throw new Error('mock Firestore delete failure');
    current=null;
  }};
  let tail=Promise.resolve();
  doc.db={denied:false,runTransaction(callback){
    const result=tail.then(async()=>{
      if(this.denied)throw Object.assign(new Error('permission denied'),{code:'permission-denied'});
      const writes=[];
      const value=await callback({
        get:async()=>({id:doc.id,ref:doc.ref,exists:!!current,data:()=>current}),
        update:(_,patch)=>writes.push(patch),
      });
      for(const patch of writes)current={...current,...patch};
      return value;
    });
    tail=result.catch(()=>{});
    return result;
  }};
  return doc;
}
async function process(f, doc) {
  f.Cloud.db=doc.db;
  f.context.doc = doc;
  await f.run('processInbox([doc]); inboxBusy');
}

test('記錄交易中止時保留原狀並回傳失敗', async () => {
  const f = fixture();
  await f.run("mutate([{id:'r1',m:10,dt:'2026-01-01'}])");
  f.DB.failRec = true;
  await assert.rejects(f.run("mutate([{id:'r1',m:20,dt:'2026-01-01'}])"), {message: '記錄未能寫入此裝置'});
  await assert.rejects(f.run("mutate([] ,['r1'])"));
  assert.equal(f.S.byId.get('r1').m, 10);
  assert.equal(f.rec.get('r1').m, 10);
  assert.equal(f.Cloud.writes.length, 1);
});

test('跨月修改依序排入舊月刪除標記與新月記錄', async () => {
  const f = fixture();
  await f.run("mutate([{id:'r1',dt:'2026-01-01'}])");
  await f.run("mutate([{id:'r1',dt:'2026-02-01'}])");
  const [tombstone, saved] = f.Cloud.writes.slice(1);
  assert.equal(tombstone.dt, '2026-01-01');
  assert.equal(tombstone.x, 1);
  assert.equal(saved.dt, '2026-02-01');
  assert.ok(saved.u > tombstone.u);
});

test('設定與版本一起提交，失敗時不排入雲端', async () => {
  const f = fixture();
  f.DB.failKV = true;
  await assert.rejects(f.run("S.settings.gold={q:3}; saveKV('settings')"));
  assert.equal(f.kv.size, 0);
  assert.equal(f.S.kvu.settings, undefined);
  assert.equal(f.Cloud.writes.length, 0);
  f.DB.failKV = false;
  await f.run("saveKV('settings')");
  assert.equal(f.kv.get('settings').gold.q, 3);
  assert.equal(f.kv.get('kvu').settings, f.Cloud.writes[0].stamp);
});

test('分期記錄完成但規則寫入中止，其他裝置保留原指令', async () => {
  const f = fixture();
  const doc = command({kind: 'inst', n: '測試分期', a: 'cash', cnt: 4, sno: 2, amt: 10, dt: '2026-01-01'});
  f.DB.failKV = true;
  await process(f, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(f.S.rules.length, 0);
  assert.deepEqual([...f.rec.keys()], ['ib_example-command_i2','ib_example-command_i3','ib_example-command_i4']);
  const reopened=fixture();
  await process(reopened, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(doc.data()._ledgerInbox.state,'review');
  assert.equal(reopened.Cloud.writes.length,0);
  assert.equal(f.Cloud.writes.filter(row => row.id).length, 3);
});

test('同步未確認或刪除失敗時，重送不重跑已寫入的同分頁操作', async () => {
  const f = fixture();
  const doc = command({kind: 'gold', q: 2});
  f.Cloud.canSync = false;
  await process(f, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(f.Cloud.writes.length, 1);
  f.Cloud.canSync = true;
  doc.ref.fail = true;
  await process(f, doc);
  assert.equal(doc.ref.deletes, 1);
  doc.ref.fail = false;
  f.context.doc = doc;
  await f.run('processInbox([doc]); processInbox([doc]); inboxBusy');
  assert.equal(doc.ref.deletes, 2);
  assert.equal(f.Cloud.writes.length, 1);
});

test('刪除失敗後重開分頁可以查到已確認的完成憑證', async () => {
  const first = fixture();
  const doc = command({kind:'gold',q:5});
  doc.ref.fail = true;
  await process(first, doc);
  const second = fixture();
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  doc.ref.fail = false;
  await process(second, doc);
  assert.equal(doc.ref.deletes, 2);
  assert.equal(second.Cloud.writes.length, 0);
});

test('無效 JSON 與找不到目標的編輯指令會保留', async () => {
  const f = fixture();
  f.context.D = {live: [], acct: new Map()};
  for(const data of [{kind:'px',p:'{'}, {kind:'edit',n:'不存在',dt:'2026-01-01'}]) {
    const doc = command(data);
    await process(f, doc);
    assert.equal(doc.ref.deletes, 0);
    assert.equal(doc.data()._ledgerInbox.state,'invalid');
  }
});

test('edit、del、bal、rensub、renproj、mvproj 重送時不重複寫入', async () => {
  for (const [data, expected] of [
    [{kind:'edit', dt:'2026-01-01', n:'測試記錄', nn:'已改名'}, row => row.n === '已改名'],
    [{kind:'del', dt:'2026-01-01', n:'測試記錄'}, row => row.x === 1],
    [{kind:'bal', dt:'2026-01-01', a:'cash', amt:100}, (_, f) => f.rec.get('ib_example-command')?.m === 90],
    [{kind:'rensub', k:'exp', c:'生活', s:'舊分類', ns:'新分類'}, row => row.s === '新分類'],
    [{kind:'renproj', o:'舊專案', nv:'新專案'}, row => row.p === '新專案'],
    [{kind:'mvproj', o:'舊專案', nv:'新專案', d1:'2026-01-01'}, row => row.p === '新專案'],
  ]) {
    const f = fixture();
    await f.run("mutate([{id:'r1', a:'cash', t:'支出', c:'生活', s:'舊分類', p:'舊專案', n:'測試記錄', dt:'2026-01-01', m:10}])");
    const doc = command(data);
    doc.ref.fail = true;
    await process(f, doc);
    assert.equal(doc.ref.deletes, 1, data.kind);
    assert.ok(expected(f.rec.get('r1'), f), data.kind);
    const writes = f.Cloud.writes.length;
    doc.ref.fail = false;
    await process(f, doc);
    assert.equal(f.Cloud.writes.length, writes, data.kind);
    assert.equal(doc.ref.deletes, 2, data.kind);
  }
});

test('子類別改名寫入一半後保留待核對指令', async () => {
  const f = fixture();
  await f.run("mutate([{id:'r1', t:'支出', c:'生活', s:'舊分類',dt:'2026-01-01'}])");
  const doc = command({kind:'rensub', k:'exp', c:'生活', s:'舊分類', ns:'新分類'});
  f.DB.failKV = true;
  await process(f, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(f.rec.get('r1').s, '新分類');
  assert.deepEqual(f.S.cats.exp[0].subs, ['舊分類']);
  f.DB.failKV = false;
  await process(f, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(doc.data()._ledgerInbox.state,'review');
  assert.equal(f.Cloud.writes.filter(row => row.id).length, 2);
});

test('本機已寫入但雲端確認中斷，重開時保留指令供核對', async () => {
  const storage = {kv:new Map()};
  const first = fixture(storage);
  const doc = command({kind:'gold',q:3});
  first.Cloud.canSync = false;
  await process(first, doc);
  assert.equal(first.Cloud.writes.length, 1);
  const reopened = fixture(storage);
  await process(reopened, doc);
  assert.equal(doc.ref.deletes, 0);
  assert.equal(reopened.Cloud.writes.length, 0);
  assert.equal(reopened.Cloud.inboxErr, undefined);
  assert.equal(doc.data()._ledgerInbox.state,'processing');
});

test('雙裝置使用同一個 Firestore 指令，只有領取成功的裝置寫入', async () => {
  const a=fixture(), b=fixture();
  const doc=command({kind:'gold',q:3});
  a.Cloud.canSync=b.Cloud.canSync=false;
  await Promise.all([process(a,doc),process(b,doc)]);
  assert.equal(a.Cloud.writes.length+b.Cloud.writes.length,1);
  assert.equal(doc.data()._ledgerInbox.state,'processing');
  assert.equal(doc.ref.deletes,0);
});

test('交易領取提交後立即中斷，其他裝置保留指令', async () => {
  const owner=fixture(), reopened=fixture();
  const doc=command({kind:'gold',q:3});
  owner.context.doc=doc;
  await owner.run("claimInbox(doc.db,doc.ref,'terminated-session')");
  await process(reopened,doc);
  assert.equal(reopened.Cloud.writes.length,0);
  assert.equal(doc.ref.deletes,0);
});

test('Firestore 不允許領取時，沒有任何本機寫入', async () => {
  const f=fixture();
  const doc=command({kind:'gold',q:3});
  doc.db.denied=true;
  await process(f,doc);
  assert.equal(f.Cloud.writes.length,0);
  assert.equal(doc.ref.deletes,0);
  assert.match(f.Cloud.inboxErr,/Firestore 規則/);
  assert.equal(f.Cloud.inboxWriteDenied,doc.ref.id);
});


test('ChatGPT 來源保留，舊版記錄可從 ID 識別', () => {
  const f = fixture();
  const chatgptId = 'chatgpt_' + 'a'.repeat(36);
  f.context.chatgptId = chatgptId;
  assert.equal(f.run("inboxCommandSource(chatgptId, {kind:'exp'})"), 'chatgpt');
  assert.equal(f.run("inboxCommandSource('legacy', {kind:'px'})"), '');
  assert.equal(f.run("inboxCommandSource('legacy', {src:'ap'})"), '');
  assert.equal(f.run("inboxRecordSource({id:'ib_'+chatgptId,tg:'claude'})"), 'chatgpt');
});

test('通知依實際收件匣連線顯示狀態', () => {
  const f = fixture();
  f.Cloud.online = true;
  const status = () => f.run('inboxConnectionStatus(Cloud)');
  assert.equal(status(), '檢查中');
  f.Cloud.inboxOk = Date.now();
  assert.equal(status(), '連線正常');
  f.Cloud.inboxErr = '指令待核對';
  assert.equal(status(), '連線正常');
  f.Cloud.inboxConnectionError = true;
  assert.equal(status(), '連線異常');
  f.Cloud.online = false;
  assert.equal(status(), '離線');
  f.Cloud.user = null;
  assert.equal(status(), '尚未登入');
  const notification = section('function openLedgerNotifications(', 'function openLedgerNotificationDetail(');
  // 正常狀態已改為靜默，詳細狀態仍用於同步設定頁。
  assert.match(notification, /refreshInboxUI/);
  assert.doesNotMatch(notification, /inboxConnectionStatus/);
  assert.doesNotMatch(notification, /最近入帳|inboxSourceStatus/);
});


test('投資市值摘要依市值遞減，清單固定台股、美股、外匯、黃金', () => {
  const context = vm.createContext({
    mktParts: () => [
      {k: '股票', p: 'invest', v: 30, sub: ''},
      {k: '黃金', p: 'gold', v: 50, sub: ''},
      {k: '外匯', p: 'fx', v: 30, sub: ''}
    ],
    holdingMarketParts: () => [
      {id: 'tw', k: '台股', p: 'invest', v: 12, n: 1, sub: '1 檔'},
      {id: 'us', k: '美股', p: 'invest', v: 18, n: 1, sub: '1 檔'},
      {id: 'other', k: '其他股票', p: 'invest', v: 0, n: 0, sub: ''}
    ],
    mktDate: () => '—', esc: String, fmt: String, money: String, IC: {}
  });
  const page = vm.runInContext(section('function pageMarket()', 'function pageFx()') + '\npageMarket()', context);
  const order = ['黃金', '股票', '外匯'];
  assert.deepEqual(Array.from(page.body.matchAll(/class="lbl">(黃金|股票|外匯)</g), m => m[1]), order);
  assert.deepEqual(Array.from(page.body.matchAll(/class="grow"><div>(黃金|台股|美股|外匯)</g), m => m[1]), ['台股','美股','外匯','黃金']);
  assert.doesNotMatch(page.body, /拖曳|mk-h/);
  assert.match(page.body, /data-act="push" data-p="invest"/);
});


test('ChatGPT 收據分項共享一組、同步後維持同組、完成憑證可去重', async () => {
  const f=fixture();
  f.S.cats.exp[0].subs.push('飲料','點心');
  const id='chatgpt_'+'b'.repeat(36);
  const lines=[{c:'生活',s:'飲料',n:'示例飲品',amt:11},{c:'生活',s:'點心',n:'示例點心*2',amt:24},{c:'生活',s:'舊分類',n:'示例商品',amt:0}];
  const data={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'12:00',amt:35,n:'示例收據',p:'測試專案',sh:'測試商店',sp:JSON.stringify(lines)};
  const doc=command(data,id);
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(doc.ref.deletes,0);
  assert.equal(f.rec.size,3);
  const records=[...f.rec.values()];
  assert.equal(new Set(records.map(r=>r.g)).size,1);
  assert.ok(records.every(r=>r.p==='測試專案'&&r.sh==='測試商店'&&!r.gn));
  assert.equal(records.reduce((sum,r)=>sum+r.m,0),-35);
  assert.deepEqual(records.map(r=>[r.s,Math.abs(r.m)]),[['飲料',11],['點心',24],['舊分類',0]]);
  assert.equal(f.Cloud.writes.length,3);
  await process(f,doc);
  assert.equal(f.Cloud.writes.length,3);
  const other=fixture();
  other.S.recs.push(...structuredClone(f.Cloud.writes));
  other.S.recs.forEach(r=>other.S.byId.set(r.id,r));
  assert.equal(new Set(other.S.recs.map(r=>r.g)).size,1);
  const renderGroups=records=>vm.runInNewContext(section('const DEC=', 'function axNum(')+section('const aggTxt=', 'const projPill=')+section('function gkey(', 'function openGroupEditor(')+'\nhomeItems(records)', {
    records, TODAY:()=> '2026-12-03', S:{search:{selMode:false}}, D:{acct:new Map()}, raw:r=>r.m, r2:n=>Math.round(n*100)/100, curOf:()=> 'TWD',
    homeRow:()=>{throw Error('收據不得拆為獨立列')}, grpName:()=> '示例收據', ruleTag:()=>'', esc:String,
    hbadge:()=>'', projPill:p=>p
  });
  const oldRecords=other.S.recs.map(r=>({...r,gn:'舊主項名稱'}));
  const view=renderGroups(other.S.recs);
  assert.match(renderGroups(oldRecords),/<span class="home-scan-title">舊主項名稱<\/span>/);
  assert.match(renderGroups(oldRecords.map((r,i)=>({...r,p:i===0?'出遊':''}))), /專案 2 個</);
  assert.equal((view.match(/data-act="grp-toggle"/g)||[]).length,1);
  assert.match(view,/>-\$35<\/span>/);
  assert.match(view,/<span class="home-scan-title">測試商店<\/span>/);
  assert.doesNotMatch(view,/舊主項名稱|示例飲品/);
  const multiShop=renderGroups(records.map((r,i)=>({...r,sh:i===0?'另一家':r.sh})));
  // 跨商家主標改為「多類別」；各商家仍可在群組明細找到。
  assert.match(multiShop,/<span class="home-scan-title">多類別<\/span>/);
  assert.doesNotMatch(multiShop,/2 個商家/);
  const noShop=other.S.recs.map(r=>({...r,sh:''}));
  assert.match(renderGroups(noShop),/<span class="home-scan-title">生活<\/span>/);
  assert.match(renderGroups(noShop.map(r=>({...r,s:'飲料'}))),/<span class="home-scan-title">飲料<\/span>/);
  assert.match(renderGroups([noShop[0],{...noShop[1],c:'其他'}]),/<span class="home-scan-title">多類別<\/span>/);
  const wrong=command({...data,amt:36},'chatgpt_'+'c'.repeat(36));
  await process(f,wrong);
  assert.equal(wrong.data()._ledgerInbox.state,'invalid');
  assert.equal(f.Cloud.writes.length,3);
  const probe=command({...data,kind:'split_probe'},'chatgpt_'+'d'.repeat(36));
  await process(f,probe);
  assert.equal(probe.data()._ledgerInbox.state,'completed');
  assert.equal(f.Cloud.writes.length,3);
  await f.run('mutate([],S.recs.map(r=>r.id))');
  await process(f,command(data,id));
  assert.equal(f.D.live.length,0);
  assert.equal(f.rec.size,3);
});


test('大項、商家及專案留白的多品項收件匣交易仍合併入帳',async()=>{
  const f=fixture();
  const lines=[{c:'生活',s:'舊分類',n:'品項甲',amt:15,p:'測試專案'},{c:'生活',s:'舊分類',n:'品項乙',amt:10,p:''}];
  const data={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'12:00',amt:25,n:'',p:'',sh:'',sp:JSON.stringify(lines)};
  const doc=command(data,'chatgpt_'+'a'.repeat(36));
  await process(f,doc);
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(f.Cloud.writes.length,2);
  const records=[...f.rec.values()];
  assert.equal(new Set(records.map(r=>r.g)).size,1);
  assert.deepEqual(records.map(r=>[r.n,r.m,r.sh,r.p,r.gn||'']),[['品項甲',-15,'','測試專案',''],['品項乙',-10,'','','']]);
  const invalid=command({...data,sp:JSON.stringify([{...lines[0],n:''},lines[1]])},'chatgpt_'+'b'.repeat(36));
  await process(f,invalid);
  assert.equal(invalid.data()._ledgerInbox.state,'invalid');
  assert.equal(f.Cloud.writes.length,2);
});

test('多品項退件在通知保留原因，完成後清除', () => {
  const f=fixture();
  vm.runInContext(section('function inboxSplitSummary(', 'function refreshInboxUI('), f.context);
  f.context.money=(n,cu)=>cu+' '+n;
  f.context.x={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'12:00',amt:320,n:'示例',
    sp:JSON.stringify([{c:'生活',s:'舊分類',n:'示例品項',amt:319}])};
  assert.match(f.run('inboxSplitSummary([x])'), /多品項待匯入 1 筆/);
  assert.match(f.run("x._ledgerInbox={state:'invalid'};inboxSplitSummary([x])"), /320：分項金額與總額不符/);
  assert.equal(f.run("x._ledgerInbox.state='completed';inboxSplitSummary([x])"), '');
});

test('可用多品項整組總額及品項名稱查帳', () => {
  const f=fixture();
  const row={rv:1,g:'sample-group',a:'cash',dt:'2026-01-01',tm:'12:00',t:'支出'};
  f.context.rows=[{...row,n:'甲',m:-135},{...row,n:'乙',m:-185},{...row,tm:'12:05',n:'丙',m:-75}];
  assert.equal(f.run("ledgerSearchRows({amount:320,item:'甲'},rows,D.acct)").total,1);
  assert.equal(f.run("ledgerSearchRows({amount:320,item:'丙'},rows,D.acct)").total,0);
  assert.equal(f.run("ledgerSearchRows({amount:135,item:'甲'},rows,D.acct)").total,1);
});

test('依原指令查回多品項退件或整組帳目', () => {
  const f=fixture();
  f.context.ref='chatgpt_'+'a'.repeat(36);
  f.context.command={spv:1,kind:'exp',a:'missing',dt:'2026-01-01',tm:'12:00',n:'範例',_ledgerInbox:{state:'invalid'}};
  const lookup=()=>f.run('splitInboxLookup(ref,command,D.live,D.acct)');
  assert.equal(lookup().inbox_status,'invalid');
  assert.equal(lookup().inbox_reason,'找不到交易帳戶');
  f.D.live=[{rv:1,g:'ib_'+f.context.ref+'_split',n:'範例',m:-10}];
  assert.equal(lookup().inbox_status,'recorded');
  assert.equal(lookup().total,1);
  f.D.live=[];f.context.command=undefined;
  assert.equal(lookup().inbox_status,'missing');
});

test('待核對的多品項補登沿用原始識別，同一筆只能補登一次', async () => {
  const f=fixture();
  f.context.ref='chatgpt_'+'a'.repeat(36);
  f.context.original={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'12:00',amt:30,n:'範例',
    sp:JSON.stringify([{c:'生活',s:'舊分類',n:'甲',amt:10},{c:'生活',s:'舊分類',n:'乙',amt:20}]),
    _ledgerInbox:{state:'review'}};
  const recovery=command({kind:'split_recover',target:f.context.ref},'chatgpt_'+'b'.repeat(36));
  recovery.db.doc=()=>({get:async()=>({data:()=>f.context.original})});
  await process(f,recovery);
  assert.equal(recovery.data()._ledgerInbox.state,'completed');
  assert.deepEqual(f.D.live.map(r=>r.id),['ib_'+f.context.ref+'_0','ib_'+f.context.ref+'_1']);
  assert.equal(f.D.live.reduce((total,r)=>total+r.m,0),-30);
  await f.run('mutate([],S.recs.map(r=>r.id))');
  assert.equal(f.run('reviewedSplitRows(original,ref).rows.length'),0);
  assert.ok(f.run("reviewedSplitRows({...original,_ledgerInbox:{state:'processing'}},ref).reason"));
});

test('既有支出跨帳戶加入同一群組，保留各自付款與時間', () => {
  const f=fixture();
  const ref='chatgpt_'+'a'.repeat(36),group='ib_'+ref+'_split';
  f.D.acct.set('card',{id:'card',cur:'TWD'});
  f.context.source={id:'entry',a:'card',n:'測試項目',m:-12,t:'支出',dt:'2026-01-01',tm:'12:05'};
  f.context.args={a:'card',n:'測試項目',amt:12,dt:'2026-01-01',tm:'12:05',target:ref};
  f.D.live=[...[1,2].map(i=>({id:'item'+i,g:group,rv:1,a:'cash',t:'支出',dt:'2026-01-01',tm:'12:00'})),f.context.source];
  const added=f.run('attachToSplit(args)').row;
  assert.equal(added.g,group);
  assert.equal(added.id,'entry');
  assert.equal(added.a,'card');
  assert.equal(added.tm,'12:05');
  assert.equal(added.m,-12);
  f.D.live[2]=added;
  assert.equal(f.run('attachToSplit(args)').row,undefined);
  f.D.live.push({...f.context.source,id:'other'});
  assert.match(f.run('attachToSplit(args)').reason,/唯一/);
});

test('Claude sp 負數折扣行：記成折扣、帳戶只扣實付、前後總資產守恆', async () => {
  const f=fixture();
  const before=f.D.live.reduce((sum,r)=>sum+r.m,0);
  const base={kind:'exp',amt:7594,a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01',n:'家樂福'};
  const lines=[{c:'生活',s:'舊分類',n:'日用品',amt:6000},{c:'生活',s:'舊分類',n:'食品',amt:3160},{c:'生活',s:'舊分類',n:'折扣',amt:-1566}];
  await process(f,command({...base,sp:JSON.stringify(lines)},'disc-neg'));
  const rows=f.D.live.filter(r=>r.g);
  assert.equal(rows.length,3);
  const d=rows.find(r=>r.t==='折扣');
  assert.ok(d);assert.equal(d.m,1566);assert.equal(d.c,'折扣');
  assert.equal(rows.filter(r=>r.t==='支出').reduce((t,r)=>t+r.m,0),-9160);
  // 總資產變動 = 實付 7594，且恰為品項合計減折扣
  assert.equal(f.D.live.reduce((sum,r)=>sum+r.m,0)-before,-7594);
  // 折扣超過品項時不轉成折扣（維持原行為，不會多出正數）
  const g=fixture();
  await process(g,command({...base,amt:10,sp:JSON.stringify([{c:'生活',s:'舊分類',n:'甲',amt:10},{c:'生活',s:'舊分類',n:'折扣',amt:-50}])},'disc-over'));
  assert.ok(g.D.live.every(r=>r.t!=='折扣'));
});

test('Claude 舊版 sp 保留，既有單分類照常入帳', async () => {
  const f=fixture();
  const base={kind:'exp',amt:30,a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01',n:'範例'};
  await process(f,command(base,'legacy-single'));
  await process(f,command({...base,sp:JSON.stringify([{c:'生活',s:'舊分類',n:'甲',amt:10},{c:'生活',s:'舊分類',n:'乙',amt:20}])},'legacy-split'));
  assert.equal(f.D.live.length,3);
  assert.deepEqual(f.D.live.filter(r=>r.g).map(r=>[r.n,r.gn]),[['甲','範例'],['乙','範例']]);
  assert.equal(f.D.live.find(r=>!r.g).n,'範例');
  assert.equal(f.D.live.reduce((sum,r)=>sum+r.m,0),-60);
});

test('同批收件匣同商家多筆自動歸為同一個 g；gid 可明確指定；單筆不受影響', async () => {
  const f=fixture();
  const base={kind:'exp',a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01'};
  for(const [amt,n,sh,gid] of [[10,'甲','全聯'],[20,'乙','全聯'],[5,'丙','7-11'],[7,'丁','','x'],[8,'戊','','x']])
    await process(f,command({...base,amt,n,sh,...(gid?{gid}:{})},'grp-'+n));
  const by=n=>f.D.live.find(r=>r.n===n);
  assert.ok(by('甲').g&&by('甲').g===by('乙').g);
  assert.ok(by('丁').g&&by('丁').g===by('戊').g&&by('丁').g!==by('甲').g);
  assert.ok(!by('丙').g);
  assert.equal(f.D.live.reduce((sum,r)=>sum+r.m,0),-50);
});

test('自動合併時間邊界：相隔 599999ms 合併，剛好 600000ms 與更久都不合併', async () => {
  const f=fixture();
  const T=1_800_000_000_000;
  let clock=T;
  f.context.Date=class extends Date{static now(){return clock}};
  const base={kind:'exp',a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01'};
  for(const [shop,gap] of [['甲店',599999],['乙店',600000],['丙店',600001],['丁店',0]]){
    clock=T;
    await process(f,command({...base,amt:10,n:shop+'一',sh:shop},'edge-'+shop+'1'));
    clock=T+gap;
    await process(f,command({...base,amt:20,n:shop+'二',sh:shop},'edge-'+shop+'2'));
  }
  const by=n=>f.D.live.find(r=>r.n===n);
  const merged=shop=>!!by(shop+'一').g&&by(shop+'一').g===by(shop+'二').g;
  assert.equal(f.D.live.length,8);
  assert.equal(merged('甲店'),true,'599999ms 應合併');
  assert.equal(merged('乙店'),false,'剛好 600000ms 不合併（邏輯為 <600000）');
  assert.equal(merged('丙店'),false,'600001ms 不合併');
  assert.equal(merged('丁店'),true,'同時送達應合併');
  assert.ok(!by('乙店二').g&&!by('丙店二').g);
});

test('自動合併：帳戶、日期、商家任一不同都不可合併（同條件為對照組）', async () => {
  const f=fixture();
  f.S.accts.push({id:'bank',name:'銀行',cur:'TWD'});
  f.D.acct.set('bank',f.S.accts[1]);
  const T=1_800_000_000_000;
  f.context.Date=class extends Date{static now(){return T}};
  const base={kind:'exp',a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01',sh:'全聯'};
  await process(f,command({...base,amt:10,n:'基準'},'diff-base'));
  const cases=[['同條件',{}],['不同帳戶',{a:'bank'}],['不同日期',{dt:'2026-01-02'}],['不同商家',{sh:'7-11'}],['帳戶日期商家全不同',{a:'bank',dt:'2026-01-02',sh:'7-11'}]];
  for(const [name,diff] of cases)
    await process(f,command({...base,...diff,amt:20,n:name},'diff-'+name));
  const by=n=>f.D.live.find(r=>r.n===n);
  assert.ok(by('基準').g&&by('基準').g===by('同條件').g,'對照組：同帳戶＋同日＋同商家應合併');
  for(const name of ['不同帳戶','不同日期','不同商家','帳戶日期商家全不同'])
    assert.ok(!by(name).g||by(name).g!==by('基準').g,name+'不可併入基準群組');
  assert.equal(new Set(f.D.live.map(r=>r.g||r.id)).size,5,'共 6 筆，僅 2 筆合併為 1 組');
});

test('多分類編輯沿用群組與發票，增刪分項後重新合計', () => {
  const context=vm.createContext({
    uid:(()=>{let i=0;return()=> 'row'+i++;})(),evalAmt:Number,
    form:{_edit:true,_receipt:{g:'stable',inv:'TEST',tg:'chatgpt'},kind:'inc',a:'cash',n:'測試收據',dt:'2026-01-01',
      splits:[{c:'生活',s:'飲料',n:'甲',amt:'0'},{c:'生活',s:'點心',n:'乙',amt:'9'}]}
  });
  vm.runInContext(section('function spMerge(', 'let _rcK='),context);
  vm.runInContext(section('function buildRecords0(', 'function recordToForm('),context);
  const read=()=>vm.runInContext('buildRecords0(form)',context);
  assert.equal(read().reduce((s,r)=>s+r.m,0),9);
  assert.equal(read().length,2);
  assert.deepEqual(Array.from(read(),r=>[r.n,r.gn]),[['甲',undefined],['乙',undefined]]);
  context.form.gn='  整組晚餐  ';
  assert.deepEqual(Array.from(read(),r=>[r.n,r.gn]),[['甲','整組晚餐'],['乙','整組晚餐']]);
  context.form.gn='';
  assert.ok(read().every(r=>r.gn===undefined));
  context.form.splits.splice(0,1,{c:'生活',s:'飲料',n:'丙',amt:'6'});
  assert.equal(read().reduce((s,r)=>s+r.m,0),15);
  context.form.splits.pop();
  assert.equal(read().length,1);
  assert.equal(read()[0].g,'stable');
  assert.equal(read()[0].inv,'TEST');
});

test('展開收據時同時顯示商品名稱與分類', () => {
  const view=vm.runInNewContext(section('function isTransferRecord(', 'function rowHTML(')+section('function homeRow(', 'function calCells(')+'\nhomeRow(record,"測試商品")',{
    record:{id:'line',rv:1,n:'測試商品',c:'生活',s:'飲料',t:'支出',dt:'2026-01-01',m:-20},
    TODAY:()=> '2026-01-01', curOf:()=> 'TWD', raw:r=>r.m, D:{acct:new Map()}, S:{search:{selMode:false}},
    ruleTag:()=>'', hbadge:()=>'', money:String, esc:String
  });
  assert.match(view,/>測試商品<\/div>/);
  assert.match(view,/>生活／飲料<\/div>/);
});


test('海外消費與手續費共享一組，名稱只在分項，重送不重複記帳', async () => {
  const f=fixture();
  f.S.settings.osShops=['測試商店'];
  f.S.accts[0].grp='信用卡';
  const data={kind:'exp',amt:200,a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01',n:'測試訂閱',sh:'測試商店'};
  await process(f,command(data,'overseas-test'));
  const items=[...f.rec.values()];
  assert.deepEqual(items.map(r=>[r.n,r.m,r.gn]),[['測試訂閱',-200,undefined],['海外交易手續費',-3,undefined]]);
  assert.ok(items[0].g);
  assert.equal(items[0].g,items[1].g);
  assert.equal(items[0].sh,'測試商店');
  assert.equal(items[1].sh,'');
  assert.ok(items[1].o>items[0].o);
  await process(f,command(data,'overseas-test'));
  assert.equal(f.rec.size,2);
  assert.equal(f.D.live.reduce((sum,r)=>sum+r.m,0),-203);
});

test('已確認的跨國費用記住唯一商家，並讓費用分項商家保持空白', async () => {
  const f=fixture();
  f.S.accts[0].grp='信用卡';
  f.S.cats.exp[0].subs.push('手續費');
  const data={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'12:00',amt:203,n:'試算',sh:'已確認商家',
    sp:JSON.stringify([{c:'生活',s:'舊分類',n:'商品',amt:200},{c:'生活',s:'手續費',n:'跨國交易手續費',amt:3}])};
  await process(f,command(data,'chatgpt_'+'a'.repeat(36)));
  assert.deepEqual([...f.rec.values()].map(r=>[r.n,r.sh,r.m]),[['商品','已確認商家',-200],['跨國交易手續費','',-3]]);
  assert.ok(f.kv.get('settings').osShops.includes('已確認商家'));
  assert.equal(f.run("isOsShop('已確認商家')"),true);
});

test('已列手續費的多分項、現金支出及關稅不另加預估費用', async () => {
  const f=fixture();
  f.S.accts[0].grp='信用卡';
  f.S.cats.exp[0].subs.push('手續費','稅捐及規費');
  const data={kind:'exp',amt:200,a:'cash',c:'生活',s:'舊分類',dt:'2026-01-01',sh:'淘寶'};
  await process(f,command({...data,n:'關稅',s:'稅捐及規費'},'customs'));
  assert.equal(f.rec.size,1);
  await process(f,command({...data,n:'商品',sp:JSON.stringify([{c:'生活',s:'舊分類',n:'商品',amt:200},{c:'生活',s:'手續費',n:'海外交易手續費',amt:3}])},'with-fee'));
  assert.equal(f.rec.size,3);
  f.S.accts[0].grp='現金';
  await process(f,command({...data,n:'現金支出'},'cash-only'));
  assert.equal(f.rec.size,4);
});

test('候選金額指令只修改同日、同帳戶、同分類中唯一匹配的既有交易', async () => {
  const date='2026-01-01';
  const entry={a:'cash',t:'支出',c:'投資',dt:date,m:-100};
  const first={...entry,id:'r1',n:'9999測試ETF'};
  const second={...entry,id:'r2',n:'測試金 8888'};
  const edit={kind:'edit_match',a:'cash',c:'投資',dt:date,amt:770,names:'["9999","8888","測試金"]'};
  for(const [rows, expected] of [
    [[first,{...second,a:'other'},{...second,id:'r3',dt:'2026-01-02'},{...second,id:'r4',c:'其他'}],'completed'],
    [[first,second],'invalid'],
    [[{...first,n:'19999'}],'invalid'],
  ]) {
    const f=fixture();
    f.context.rows=rows;
    await f.run('mutate(rows)');
    const doc=command(edit,'chatgpt_'+'a'.repeat(36));
    await process(f,doc);
    assert.equal(doc.data()._ledgerInbox.state,expected);
    assert.equal(f.rec.size,rows.length);
    assert.equal(f.rec.get('r1').m,expected==='completed'?-770:-100);
    assert.equal(doc.ref.deletes,0);
    if(f.rec.has('r2'))assert.equal(f.rec.get('r2').m,-100);
    const writes=f.Cloud.writes.length;
    await process(f,doc);
    assert.equal(f.Cloud.writes.length,writes);
  }
});

test('模糊搜尋同時比對日期、時間、商家、帳戶、專案與分項', () => {
  const f=fixture();
  f.context.query={from:'2026-01-02',to:'2026-01-02',time:'12:00',end_time:'12:59',
    merchant:'kk day',account:'測試銀行',project:'旅遊',item:'9999',amount:208};
  const matching={a:'account',dt:'2026-01-02',tm:'12:30',n:'９９９９ 測試ETF',sh:'KKday',p:'國內旅遊',m:-208};
  f.context.rows=[matching,{...matching,tm:'13:00'},{...matching,p:'居家'},{...matching,n:'8888'},{...matching,a:'other'}];
  f.context.accounts=new Map([['account',{name:'測試銀行證券',cur:'TWD'}]]);
  const result=f.run('ledgerSearchRows(query,rows,accounts)');
  assert.equal(result.total,1);
  assert.equal(result.rows[0].name,matching.n);
  assert.equal(result.rows[0].amount,208);
  assert.equal(result.rows[0].project,matching.p);
  assert.equal(f.run('ledgerSearchRows(query,Array(13).fill(rows[0]),accounts).rows.length'),5);
});

test('持股查詢限定組合，保留零股數並按代號分頁', () => {
  const f=fixture();
  f.context.holdings=[
    ...['9001','9002','9003','9004','9005','9006'].map((code,i)=>({pf:'測試甲',code,sh:i,cost:123})),
    {pf:'測試乙',code:'9001',sh:100}
  ];
  const read=query=>{
    f.context.query=query;
    return JSON.parse(JSON.stringify(f.run('ledgerHoldingRows(query,holdings)')));
  };
  const result=read({query:'持股查詢：測試甲'});
  assert.equal(result.total,6);
  assert.equal(result.rows.length,5);
  assert.deepEqual(result.rows[0],{portfolio:'測試甲',symbol:'9001',shares:0,currency:'TWD'});
  assert.deepEqual(read({query:'持股查詢：測試甲',name:'9005'}).rows.map(row=>row.symbol),['9006']);
  assert.deepEqual(read({query:'持股查詢：測試乙',item:'9001,9002'}).rows.map(row=>row.shares),[100]);
  assert.equal(read({query:'持股查詢：測試'}).inbox_status,'missing');
  assert.equal(read({query:'持股查詢：測試甲',project:'測試乙'}).inbox_status,'invalid');
  assert.equal(f.Cloud.writes.length,0);
});

test('修改提示依指令來源顯示 ChatGPT 或 Claude', async () => {
  for(const [id,label] of [['chatgpt_'+'a'.repeat(36),'ChatGPT'],['claude-edit','Claude']]){
    const f=fixture();
    const messages=[];
    f.context.toast=message=>messages.push(message);
    await f.run("mutate([{id:'r1',a:'cash',t:'支出',c:'生活',s:'舊分類',n:'測試記錄',dt:'2026-01-01',m:-10}])");
    await process(f,command({kind:'edit',n:'測試記錄',dt:'2026-01-01',amt:20},id));
    assert.equal(f.rec.get('r1').m,-20);
    assert.ok(messages.some(message=>message.startsWith(label+' 幫你修改了')));
  }
});

test('股票買入保存成交股數，改金額依原單價調整持股', async () => {
  const f=fixture();
  f.S.cats.exp.push({n:'投資',subs:['股票買入']});
  const data={kind:'stock_buy',amt:1000,a:'cash',c:'投資',s:'股票買入',n:'9999 測試股票',dt:'2026-01-01',hsq:10};
  const id='chatgpt_'+'e'.repeat(36);
  await process(f,command({...data,hsq:1.5},'invalid-shares'));
  assert.equal(f.rec.size,0);
  await process(f,command(data,id));
  const record=f.rec.get('ib_'+id);
  assert.deepEqual([record.m,record.hsc,record.hsq,record.hsa],[-1000,'9999',10,1000]);
  let today='2026-01-01';
  const c=vm.createContext({S:f.S,D:f.D,PX:null,HOLD_FROM:'2026-01-01',TODAY:()=>today,uid:()=> 'test-holding',
    fetch:async()=>({ok:false}),PRICE_URL:'https://example.test',toast() {},render() {},async saveKV() {},clearTimeout,setTimeout,setInterval() {}});
  vm.runInContext(section('function validTradeShares(', 'function isRetainedInbox(')+
    section('function holdCodeOf(', '/* ---------- 存錢目標'),c);
  f.S.ready=true;
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,10);
  await process(f,command({kind:'edit',dt:data.dt,n:data.n,amt:1500},'test-edit'));
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,10);
  today='2026-01-02';
  c.PX={d:today,p:{'9999':['測試股票',95,'TWD',today]}};
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,10);
  c.PX={d:today,p:{'9999':['測試股票',95,'TWD','2026-01-01']}};
  await vm.runInContext('holdSync()',c);
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,15);
  f.context.deletedId='ib_'+id;
  await f.run('mutate([], [deletedId])');
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,0);
});

test('歷史收盤價補算美股，庫存核對日前的買入不重加', async () => {
  const f=fixture();
  f.context.pxApply=()=>{};
  f.context.quoteInbox={d:'2026-11-30',p:JSON.stringify({TEST:['測試股票',22,'USD','2026-11-30']}),
    h:JSON.stringify({TEST:{'2026-11-16':20,'2026-11-17':20,'2026-11-19':20,'2026-12-01':99}})};
  f.run('applyPrivatePriceInbox(quoteInbox)');
  f.context.legacyQuote={d:'2026-11-16',p:JSON.stringify({TEST:['測試股票',20,'USD','2026-11-16']})};
  f.run('applyPrivatePriceInbox(legacyQuote)');
  assert.equal(f.S.settings.pxx.p.TEST[1],22);
  assert.equal(f.S.settings.pxx.h.TEST['2026-11-16'],20);
  assert.equal(f.S.settings.pxx.h.TEST['2026-12-01'],undefined);

  const position={id:'test-holding',pf:'測試甲',code:'TEST',sh:1};
  const buy=(id,dt,tm)=>({id,dt,tm,t:'支出',c:'投資',s:'股票買入',n:'TEST 測試股票',m:-5});
  f.S.settings.hold=[position];
  f.S.recs=[buy('one','2026-11-16','09:00')];
  f.S.byId=new Map(f.S.recs.map(r=>[r.id,r]));
  f.D.live=f.S.recs;
  f.S.ready=true;
  const c=vm.createContext({S:f.S,D:f.D,PX:null,HOLD_FROM:'2026-11-16',TODAY:()=> '2026-11-30',uid:()=> 'test-holding',
    curOf:()=> 'USD',rateOf:()=>1,toast(){},render(){},async saveKV(){},setTimeout,clearTimeout,setInterval(){}});
  vm.runInContext(section('function validTradeShares(', 'function isRetainedInbox(')+
    section('function holdCodeOf(', '/* ---------- 存錢目標'),c);
  await vm.runInContext('holdSync()',c);
  await vm.runInContext('holdSync()',c);
  assert.equal(position.sh,1.25);

  const snapshot=command({kind:'manage_ledger',op:'holding',dt:'2026-11-17',tm:'14:30',
    cfg:JSON.stringify({portfolio:'測試甲',symbol:'TEST',shares:2.12345})},'chatgpt_'+'d'.repeat(36));
  await process(f,snapshot);
  assert.equal(f.S.settings.hold[0].sh,2.12345);
  f.D.live=[buy('covered','2026-11-17','14:00'),buy('later','2026-11-19','14:00')];
  for(const r of f.D.live)f.S.byId.set(r.id,r);
  await vm.runInContext('holdSync()',c);
  await vm.runInContext('holdSync()',c);
  assert.equal(f.S.settings.hold[0].sh,2.37345);
  assert.equal(f.S.settings.hlog.covered,undefined);
  assert.equal(f.S.settings.hlog.later.sh,0.25);
  assert.equal(f.S.settings.hlog.one,undefined);
});

test('發票可在原群組展開為各品項，維持原總額與分項專案', async () => {
  const f=fixture();
  const original='chatgpt_'+'a'.repeat(36), revise='chatgpt_'+'b'.repeat(36);
  const base={spv:1,kind:'exp',a:'cash',cu:'TWD',dt:'2026-01-01',tm:'13:30',sh:'示例商家',n:'示例',inv:'AB-00000001',amt:30};
  const line=(n,amt,p)=>({c:'生活',s:'舊分類',n,amt,...(p?{p}:{})});
  await process(f,command({...base,sp:JSON.stringify([line('食材',30)])},original));
  const input={...base,kind:'split_revise',target:original,sp:JSON.stringify([line('示例甲',20,'示例專案'),line('示例乙',10)])};
  const wrong=command({...input,sh:'其他商家'},'chatgpt_'+'c'.repeat(36));
  await process(f,wrong);
  assert.equal(wrong.data()._ledgerInbox.state,'invalid');
  const doc=command(input,revise);
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(f.D.live.length,2);
  assert.deepEqual(f.D.live.map(r=>[r.n,r.m,r.p]),[['示例甲',-20,'示例專案'],['示例乙',-10,'']]);
  assert.ok(f.D.live.every(r=>r.g==='ib_'+original+'_split'));
  await process(f,doc);
  assert.equal(f.D.live.length,2);
});

test('多類別摘要依照指定與未指定的專案組數顯示', () => {
  const context = vm.createContext({});
  vm.runInContext(section('function receiptProjectText(', 'const projPill='), context);
  const label = (...projects) => {
    context.rows = projects.map(p => ({p}));
    return vm.runInContext('receiptProjectText(rows)', context);
  };
  assert.equal(label('', undefined), '');
  assert.equal(label('出遊', '出遊'), '出遊');
  assert.equal(label('出遊', '', undefined), '2 個專案');
  assert.equal(label('出遊', '日常', '日常'), '2 個專案');
  assert.equal(label('出遊', '日常', ''), '3 個專案');
});

test('ChatGPT 轉帳成對入帳，重送及本機寫入失敗都不會扣兩次', async () => {
  const f=fixture();
  for(const account of [{id:'bank',name:'示例銀行',cur:'TWD'},{id:'jpy',name:'示例外幣',cur:'JPY'}]){
    f.S.accts.push(account);
    f.D.acct.set(account.id,account);
  }
  const base={kind:'transfer',a:'bank',a2:'cash',amt:100,cu:'TWD',dt:'2026-01-01',tm:'10:30'};
  const ref='chatgpt_'+'e'.repeat(36);
  await process(f,command({...base,a2:'jpy'},'chatgpt_'+'c'.repeat(36)));
  await process(f,command({...base,a2:'bank'},'chatgpt_'+'d'.repeat(36)));
  assert.equal(f.D.live.length,0);
  f.DB.failRec=true;
  await process(f,command(base,'chatgpt_'+'f'.repeat(36)));
  assert.equal(f.D.live.length,0);
  f.DB.failRec=false;
  const doc=command(base,ref);
  await process(f,doc);
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(doc.ref.deletes,0);
  assert.deepEqual(f.D.live.map(r=>[r.t,r.a,r.m,r.k,r.tg]),[
    ['轉出','bank',-100,'ib_'+ref,'chatgpt'],['轉入','cash',100,'ib_'+ref,'chatgpt']
  ]);
  assert.equal(f.Cloud.writes.length,2);
});

test('Claude 轉帳（自動文件 ID）成對入帳、標記來源，重送不會重複入帳並刪除指令', async () => {
  const f=fixture();
  f.S.accts.push({id:'bank',name:'示例銀行',cur:'TWD'});
  const base={kind:'transfer',a:'bank',a2:'cash',amt:1000,cu:'TWD',dt:'2026-01-01',tm:'10:30'};
  const id='AutoId1234567890abcd';
  const doc=command(base,id);
  await process(f,doc);
  assert.equal(doc.ref.deletes,1);
  assert.deepEqual(f.D.live.map(r=>[r.t,r.a,r.m,r.k,r.tg]),[
    ['轉出','bank',-1000,'ib_'+id,'claude'],['轉入','cash',1000,'ib_'+id,'claude']
  ]);
  await process(f,command(base,id));
  assert.equal(f.D.live.length,2);
  const wrongPair=command({...base,a2:'bank'},'AutoId0000000000other');
  await process(f,wrongPair);
  assert.equal(f.D.live.length,2);
  assert.equal(wrongPair.data()._ledgerInbox.state,'invalid');
  const correction=command({...base,ntm:'10:25'},'AutoId1111111111fix00');
  await process(f,correction);
  assert.deepEqual(f.D.live.map(r=>[r.t,r.a,r.m,r.tm,r.tg]),[
    ['轉出','bank',-1000,'10:25','claude'],['轉入','cash',1000,'10:25','claude']
  ]);
});

test('轉帳時間更正只更新唯一相符的兩側，不影響帳戶或金額', async () => {
  const f=fixture();
  f.S.accts.push({id:'bank',name:'示例銀行',cur:'TWD'});
  const base={kind:'transfer',a:'bank',a2:'cash',amt:150,cu:'TWD',dt:'2026-01-01',tm:'10:30'};
  await process(f,command(base,'chatgpt_'+'a'.repeat(36)));
  const missing=command({...base,tm:'10:29',ntm:'10:25'},'chatgpt_'+'b'.repeat(36));
  await process(f,missing);
  assert.equal(missing.data()._ledgerInbox.state,'invalid');
  const correction=command({...base,ntm:'10:25'},'chatgpt_'+'c'.repeat(36));
  await process(f,correction);
  await process(f,correction);
  assert.equal(correction.data()._ledgerInbox.state,'completed');
  assert.deepEqual(f.D.live.map(r=>[r.t,r.a,r.m,r.tm]),[
    ['轉出','bank',-150,'10:25'],['轉入','cash',150,'10:25']
  ]);
  assert.equal(f.Cloud.writes.length,4);
});

test('儲存投資可立即回應，同時抓價只下載一次，失敗後可重試', async()=>{
  let finish, calls=0;
  const events=[];
  const context=vm.createContext({AbortController,clearTimeout,setTimeout,PRICE_URL:'https://example.test/prices',
    fetch(){calls++;return new Promise(resolve=>{finish=resolve})},
    render(){events.push('render')},toast(value){events.push(value)},scheduleRender(){}});
  vm.runInContext(section('let priceRequest=null;', 'async function loadPrices(force)')+
    'function loadPrices(){return fetchPriceTable()}',context);
  context.showSavedInvestment('已加入');
  const pending=context.fetchPriceTable();
  assert.deepEqual(events,['render','已加入']);
  assert.equal(calls,1);
  finish({ok:false});
  assert.equal(await pending,null);
  const retry=context.fetchPriceTable();
  assert.equal(calls,2);
  finish({ok:true,json:async()=>({d:'2026-01-02'})});
  assert.equal((await retry).d,'2026-01-02');
});

test('點選多類別交易直接以第一個分項開啟編輯',()=>{
  const edits=[];
  const records=[{id:'later',t:'支出',o:2},{id:'first',t:'支出',o:1}];
  const context={grpMembers:key=>key==='group'?[...records]:[],closeSheet(){},
    recordToForm:r=>({id:r.id}),openEditor:(form,editing)=>edits.push([form.id,editing])};
  vm.runInNewContext(section('function openGroupEditor(', 'function openGroupSummary(')+
    "\nopenGroupEditor('missing');openGroupEditor('group');",context);
  assert.deepEqual(edits,[['first',true]]);
});

test('跨幣別整組更換帳戶保留原幣金額，並以指定匯率入帳',async()=>{
  const f=fixture();
  const target={id:'usd',cur:'USD',name:'美元帳戶'};
  f.D.acct.set(target.id,target);
  const rows=[10,75].map((amount,i)=>({id:'sample'+i,g:'group',a:'cash',t:'支出',m:-amount,dt:'2026-01-01',tm:'09:00',n:'sample'+i}));
  f.S.recs.push(...rows);
  rows.forEach(r=>f.S.byId.set(r.id,r));
  f.D.live=rows;
  f.D.groups=new Map([['group',rows]]);
  f.context.raw=r=>r.m;
  const args={kind:'revise_record',op:'edit',scope:'group',n:'sample0',dt:'2026-01-01',tm:'09:00',a:'cash',na:'usd',ga:85};
  await process(f,command(args,'chatgpt_'+'a'.repeat(36)));
  assert.equal(f.rec.size,0);
  const ok=command({...args,fx:0.032},'chatgpt_'+'e'.repeat(36));
  await process(f,ok);
  assert.equal(ok.data()._ledgerInbox.state,'completed');
  assert.deepEqual([...f.rec.values()].map(r=>[r.a,r.m,r.cu,r.xr]),[['usd',-10,'TWD',0.032],['usd',-75,'TWD',0.032]]);
});

test('退款保留原交易且同一筆全額退款不重複入帳',async()=>{
  const f=fixture();
  const original={id:'purchase',n:'sample',m:-85,a:'cash',t:'支出',dt:'2026-01-01',tm:'09:00'};
  f.S.recs.push(original);f.S.byId.set(original.id,original);f.D.live=[original];
  f.context.raw=r=>r.m;
  const args={kind:'revise_record',op:'refund',scope:'single',n:'sample',dt:original.dt,tm:original.tm,a:'cash',ga:85,rd:'2026-01-02'};
  await process(f,command(args,'chatgpt_'+'a'.repeat(36)));
  await process(f,command({...args,rd:'2026-01-03'},'chatgpt_'+'b'.repeat(36)));
  assert.deepEqual([...f.rec.values()].map(r=>[r.m,r.dt]),[[85,'2026-01-02']]);
  assert.equal(f.S.byId.get(original.id).m,-85);
});

test('更改總預算時保留既有分類預算',async()=>{
  const f=fixture();
  f.S.budgets={total:500,cats:{生活:300},roll:true};
  const doc=command({kind:'manage_ledger',op:'budget',n:'',dt:'2026-01-01',tm:'09:00',cfg:'{"category":"","amount":800}'},'chatgpt_'+'a'.repeat(36));
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(f.S.budgets.total,800);
  assert.equal(f.S.budgets.cats.生活,300);
  assert.equal(f.S.budgets.roll,true);
});

test('修改分期只重算未到期本金利息，寫入失敗時整組復原',async()=>{
  const f=fixture();
  const plan={id:'plan',fq:'I',name:'測試分期',start:'2026-01-01',total:300,n:3,rate:0,a:'cash'};
  const principals=[1,2,3].map(month=>({id:'p'+month,g:plan.id,t:'支出',a:'cash',dt:'2026-0'+month+'-01',m:-100,o:month}));
  f.S.rules=[plan];
  f.S.recs.push(...principals);
  principals.forEach(r=>f.S.byId.set(r.id,r));
  f.D.live=principals;
  f.D.groups=new Map([[plan.id,principals]]);
  const data={kind:'manage_ledger',op:'update_installment',n:plan.name,dt:'2026-01-01',tm:'09:00',cfg:'{"count":5,"rate":12}'};
  f.DB.failKV=true;
  await process(f,command(data,'chatgpt_'+'a'.repeat(36)));
  assert.equal(f.rec.size,0);
  assert.equal(f.S.rules[0].n,3);
  f.DB.failKV=false;
  const doc=command(data,'chatgpt_'+'b'.repeat(36));
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  assert.equal(f.S.byId.get('p1').m,-100);
  assert.equal(f.rec.has('p1'),false);
  assert.equal(f.kv.get('rules')[0].n,5);
  assert.equal(f.S.rules[0].rate,12);
  const future=[...f.rec.values()].filter(r=>r.t==='支出');
  assert.equal(future.length,4);
  assert.equal(future.reduce((sum,r)=>sum-r.m,0),200);
  assert.ok([...f.rec.values()].some(r=>r.t==='利息'&&r.m<0));
});

test('當天先抓到舊收盤價，稍後仍會更新成當日價格',async()=>{
  const holding={code:'7777',pxd:'2026-11-24',px:100};
  let time=1000,table={d:'2026-11-24',p:{7777:['測試',100,'TWD','2026-11-24']}};
  const context=vm.createContext({S:{settings:{hold:[holding]}},Date:{now:()=>time},US_NAMES:{},goldG:()=>0,
    goldApply:()=>false,saveKV:async()=>{},holdSyncSoon:()=>{}});
  vm.runInContext('let PX=null;let lastPriceRefresh=0;'+
    section('function pxApply(', 'let priceRequest=null;')+
    section('async function loadPrices(force)', "document.addEventListener('visibilitychange'"),context);
  context.fetchPriceTable=async()=>table;
  await context.loadPrices(false);
  time+=300001;
  table={d:'2026-11-25',p:{7777:['測試',110,'TWD','2026-11-25']}};
  assert.equal(await context.loadPrices(false),true);
  assert.equal(holding.px,110);
  assert.equal(holding.pxd,'2026-11-25');
});


test('多期與小數分期的本金合計等於原金額、各期不會出現負本金', () => {
  const f = fixture();
  for (const [total, periods, rate] of [[100, 60, 0], [100.01, 60, 0], [100.01, 60, 5], [9000, 3, 0]]) {
    const plan = f.run(`amortize(${total},${periods},${rate})`);
    assert.equal(plan.length, periods);
    assert.ok(plan.every(row => row.pr >= 0 && row.int >= 0));
    const principalCents = plan.reduce((sum, row) => sum + Math.round(row.pr * 100), 0);
    assert.equal(principalCents, Math.round(total * 100));
  }
});

test('編輯目標餘額時只扣除該帳戶且已入帳的舊記錄', () => {
  const f = fixture();
  f.D.bal = new Map([['cash', 962], ['bank', 500]]);
  f.S.byId.set('adjustment', {a:'cash', dt:'2026-01-01', m:385});
  f.S.byId.set('future', {a:'cash', dt:'2026-01-02', m:700});
  vm.runInContext(section('function balanceForAdjustment(', 'function acctOptions('), f.context);
  assert.equal(f.run("balanceForAdjustment({a:'cash',dt:'2026-01-01',ids:['adjustment','future']}).base"), 577);
  assert.equal(f.run("balanceForAdjustment({a:'bank',dt:'2026-01-01',ids:['adjustment']}).base"), 500);
  assert.equal(f.run("962-balanceForAdjustment({a:'cash',dt:'2026-01-01',ids:['adjustment']}).base"), 385);
});

test('既有 Apple Pay 捷徑指令可入帳，重送相同指令不會新增第二筆', async () => {
  const f = fixture();
  f.context.p2 = n => String(n).padStart(2, '0');
  f.context.suggestCat = () => ({c: '生活', s: '舊分類'});
  f.context.dupOf = () => null;
  vm.runInContext(section('function apAmt(', 'function pageApplePay('), f.context);
  const payload = {src: 'ap', shop: '測試商家', amt: 'NT$125', card: '測試卡', at: '2026-01-01T09:08'};
  const id = 'apple-pay-test';
  await process(f, command(payload, id));
  await process(f, command(payload, id));
  assert.equal(f.S.recs.length, 1);
  const record = f.S.recs[0];
  assert.equal(record.tg, 'ap');
  assert.equal(record.m, -125);
  assert.equal(record.sh, '測試商家');
  assert.equal(record.tm, '09:08');
});

test('精確修改只更新合成測試帳本的唯一原記錄，兩台裝置取得同一筆同步結果',async()=>{
  const f=fixture();
  const base={a:'cash',dt:'2026-01-03',tm:'00:00',f:0,d:0,w:'測試對象',p:'測試專案',u:4};
  const rows=[
    {...base,id:'expense',t:'支出',c:'生活',s:'日用',n:'測試品項',m:-27},
    {...base,id:'receive',t:'應收款項',c:'應收款項',s:'收款',n:'',m:83},
    {...base,id:'pay',t:'應付款項',c:'應付款項',s:'還款',m:-45},
  ];
  const month=Object.fromEntries(rows.map(r=>[r.id,JSON.stringify(r)]));
  f.context.month=month;
  f.context.rows=rows;
  const target=r=>({dt:r.dt,tm:r.tm,a:r.a,amount:Math.abs(r.m),c:r.c,s:r.s,t:r.t,...(r.n?{n:r.n}:{})});
  const changes={dt:'2026-01-08',tm:'10:30'};
  for(const r of rows){
    f.context.req={target:target(r),changes};
    assert.equal(f.run('validExactRevision(req)'),true);
    const outcome=f.run('exactInboxRevision(req,month)');
    assert.equal(outcome.status,'applied');
    assert.deepEqual({...outcome.updated,u:r.u},{...r,...changes});
    month[r.id]=JSON.stringify(outcome.updated);
  }
  assert.equal(Object.values(month).map(JSON.parse).reduce((sum,r)=>sum+r.m,0),rows.reduce((sum,r)=>sum+r.m,0));
  f.context.req={target:target(rows[1]),changes};
  assert.equal(f.run('exactInboxRevision(req,month).status'),'no_match');
  f.context.duplicates={receive:rows[1],second:{...rows[1],id:'second'}};
  assert.equal(f.run('exactInboxRevision(req,duplicates).status'),'multiple_matches');
  f.context.req.target.id='receive';
  assert.equal(f.run('exactInboxRevision(req,duplicates).updated.id'),'receive');
  f.context.req.changes={m:1};
  assert.equal(f.run('validExactRevision(req)'),false);

  const row=rows[1],reference='chatgpt_'+'b'.repeat(36),owner='example-user';
  const commandPath='users/'+owner+'/inbox/'+reference,monthPath='users/'+owner+'/mon/2026-01',infoPath='users/'+owner+'/kv/botinfo';
  const fixtureDocs=new Map([[commandPath,{_ledgerInbox:{state:'processing',token:'test-token'}}],
    [monthPath,{r:{[row.id]:JSON.stringify(row)}}],[infoPath,{}]]);
  let commits=0;
  const db={doc:path=>path,async runTransaction(callback){
    const pending=new Map(),snapshot=path=>({exists:fixtureDocs.has(path),data:()=>fixtureDocs.get(path)});
    await callback({get:async path=>snapshot(path),set(path,value){
      pending.set(path,{...fixtureDocs.get(path),r:{...fixtureDocs.get(path)?.r,...value.r}});
    },update(path,value){pending.set(path,{...fixtureDocs.get(path),...value})}});
    for(const [path,value] of pending)fixtureDocs.set(path,value);
    if(pending.size)commits++;
  }};
  const crypto=f.context.crypto, key='34'.repeat(32);
  f.context.Cloud.db=db;
  f.context.MCOL='mon';
  f.context.firebase.firestore.FieldPath=class {};
  f.context.window.APP_VER='test-version';
  Object.assign(f.context,{TextEncoder,atob,btoa,reference,
    request:{id:reference,owner,expires:Date.now()+60000,key,target:{...target(row),id:row.id},changes:{dt:'2026-01-08'}},
    exactDoc:{id:reference,ref:commandPath}});
  f.run('signedLedgerEnvelope=async()=>request');
  await f.run("applyExactInboxRevision(Cloud.db,Cloud.user.uid,exactDoc,'test-token')");
  await f.run("applyExactInboxRevision(Cloud.db,Cloud.user.uid,exactDoc,'test-token')");
  assert.equal(commits,1);
  assert.equal(fixtureDocs.get(commandPath)._ledgerInbox.state,'completed');
  const confirmed=JSON.parse(fixtureDocs.get(monthPath).r[row.id]);
  assert.deepEqual({...confirmed,u:row.u},{...row,dt:'2026-01-08',ae:'chatgpt'});
  for(const device of [fixture(),fixture()]){
    device.context.incoming=[structuredClone(confirmed)];
    vm.runInContext(section('function applyRemoteRecs(', 'let rT;'),device.context);
    await device.run('applyRemoteRecs(incoming)');
    assert.equal(device.S.byId.get(row.id).dt,confirmed.dt);
    assert.equal(device.S.byId.get(row.id).m,row.m);
  }
  const encrypted=fixtureDocs.get(infoPath).chatgptSearchReplies[reference];
  const aes=await crypto.subtle.importKey('raw',Buffer.from(key,'hex'),'AES-GCM',false,['decrypt']);
  const receipt=JSON.parse(Buffer.from(await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(encrypted.iv,'base64'),
    additionalData:Buffer.from(reference)},aes,Buffer.from(encrypted.data,'base64'))));
  assert.deepEqual([receipt.status,receipt.app_verified,receipt.record_id,receipt.date,receipt.time],
    ['applied',true,row.id,'2026-01-08',row.tm]);
});

test('通知面板列出最近五筆：只列 AI、多品項合併一筆、週期自動新增不列入但 AI 修改列入', async () => {
  const f = fixture();
  f.context.esc = String;
  f.context.money = (v, cur = 'TWD') => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.S.actlog = [];
  const base = {a: 'cash', t: '收入', c: '薪資', s: '薪資', f: 0, d: 0, dt: '2026-12-04', tm: '08:00', sh: '台塑石化', g: 'g1'};
  // Claude 經收件匣寫入 8 項合併薪資
  f.run("actSource='claude'");
  await f.run('mutate(' + JSON.stringify(Array.from({length: 8}, (_, i) => ({...base, id: 'ib_x_' + i, n: '項目' + i, m: i === 7 ? 56636 - 7000 * 1 : 1000}))) + ')');
  f.run("actSource=''");
  let list = f.run('recentActivity(5)');
  assert.equal(list.length, 1, '8 項同組只算一筆');
  assert.equal(list[0].cnt, 8);
  assert.equal(list[0].src, 'claude');
  assert.equal(list[0].act, 'add');
  assert.equal(list[0].st, 'completed');
  assert.equal(list[0].n, '台塑石化');
  assert.equal(list[0].m, 7 * 1000 + 56636 - 7000);
  // 手動修改不列入
  await f.run("mutate([{...S.byId.get('ib_x_0'),m:1004}])");
  assert.equal(f.run('recentActivity(5)').length, 1);
  // AI 修改其中一項金額：動作為修改、來源為 Claude
  f.run("actSource='claude'");
  await f.run("mutate([{...S.byId.get('ib_x_0'),m:1005}])");
  f.run("actSource=''");
  list = f.run('recentActivity(5)');
  assert.equal(list.length, 2);
  assert.equal(list[0].act, 'edit');
  assert.equal(list[0].src, 'claude');
  assert.equal(list[0].m, 1005);
  // 內容沒變的重寫不列入
  f.run("actSource='claude'");
  await f.run("mutate([{...S.byId.get('ib_x_0')}])");
  f.run("actSource=''");
  assert.equal(f.run('recentActivity(5)').length, 2);
  // 整組刪除：一筆，動作為刪除，金額為舊內容
  f.run("actSource='claude'");
  await f.run("mutate([],['ib_x_0','ib_x_1'])");
  f.run("actSource=''");
  list = f.run('recentActivity(5)');
  assert.equal(list[0].act, 'del');
  assert.equal(list[0].cnt, 2);
  assert.equal(list[0].m, 1005 + 1000);
  // 週期規則自動新增的記錄不列入；AI 修改週期記錄會列入
  f.S.rules = [{id: 'rule1', fq: 'M', cnt: 12}];
  f.context.ruleTag = r => /^rule1_\d+_\d+$/.test(r.id) ? 'x' : '';
  await f.run("mutate([{id:'rule1_0_0',a:'cash',t:'支出',c:'生活',s:'舊分類',m:-100,f:0,d:0,n:'房租',dt:'2026-12-05'}])");
  assert.equal(f.run('recentActivity(5)').length, 3);
  f.run("actSource='claude'");
  await f.run("mutate([{...S.byId.get('rule1_0_0'),m:-90}])");
  f.run("actSource=''");
  list = f.run('recentActivity(5)');
  assert.equal(list.length, 4);
  assert.equal(list[0].act, 'edit');
  assert.equal(list[0].n, '房租');
  // 只取最近五筆
  f.run("actSource='claude'");
  for (let i = 0; i < 6; i++) await f.run(`mutate([{id:'n${i}',a:'cash',t:'支出',c:'生活',s:'舊分類',m:-${i + 1},f:0,d:0,n:'品${i}',dt:'2026-12-02'}])`);
  f.run("actSource=''");
  assert.equal(f.run('recentActivity(5)').length, 5);
  const html = f.run('recentActivityHTML()');
  assert.match(html, /最近修改的五筆紀錄/);
  assert.equal((html.match(/data-act-log=/g) || []).length, 5);
});

test('通知面板：別台裝置經雲端同步收到的 AI 新增／修改／刪除也列入，手動修改 AI 記錄不列入', async () => {
  const f = fixture();
  f.context.esc = String;
  f.context.money = (v) => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.context.ensureCats = () => {};
  f.context.DB.putRecs = async () => {};
  f.context.recompute = () => {};
  f.context.scheduleRender = () => {};
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const i = html.indexOf('function applyRemoteRecs('), j = html.indexOf('let rT;function scheduleRender');
  f.run(html.slice(i, j));
  f.S.actlog = [];
  const now = Date.now();
  const rec = {id: 'ib_r1', a: 'cash', t: '收入', c: '薪資', s: '薪資', f: 0, d: 0, n: '協助處理事務', dt: '2026-12-02', tm: '16:33', m: 1500, tg: 'claude', ae: 'claude', u: now};
  // 別台處理的 Claude 新增
  await f.run('applyRemoteRecs(' + JSON.stringify([rec]) + ')');
  let list = f.run('recentActivity(5)');
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].src, list[0].act, list[0].m], ['claude', 'add', 1500]);
  // 別台 Claude 修改金額
  await f.run('applyRemoteRecs(' + JSON.stringify([{...rec, m: 1200, u: now + 5}]) + ')');
  list = f.run('recentActivity(5)');
  assert.deepEqual([list.length, list[0].act, list[0].m], [2, 'edit', 1200]);
  // 手動修改（mutate 無 actSource）：清掉 ae，不列入
  await f.run("mutate([{...S.byId.get('ib_r1'),m:1100}])");
  assert.equal(f.S.byId.get('ib_r1').ae, undefined);
  assert.equal(f.run('recentActivity(5)').length, 2);
  // 別台 Claude 刪除（刪除標記帶 ae）
  await f.run('applyRemoteRecs(' + JSON.stringify([{id: 'ib_r1', x: 1, dt: '2026-12-02', ae: 'claude', u: Date.now() + 100}]) + ')');
  list = f.run('recentActivity(5)');
  assert.deepEqual([list.length, list[0].act], [3, 'del']);
  // 沒有 ae（別台手動）或整批初次同步：不列入
  await f.run('applyRemoteRecs(' + JSON.stringify([{...rec, id: 'm1', ae: undefined, tg: '', u: now + 9}]) + ')');
  await f.run('applyRemoteRecs(' + JSON.stringify([{...rec, id: 'b1', u: now + 9}]) + ',true)');
  assert.equal(f.run('recentActivity(5)').length, 3);
});

test('通知面板顯示尚未完成的 ChatGPT 多品項指令狀態', () => {
  const f = fixture();
  f.context.esc = String;
  f.context.money = (v) => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.S.actlog = [];
  f.Cloud.inboxSplits = [
    {kind: 'exp', spv: 1, dt: '2026-12-01', tm: '10:00', n: '全聯', amt: 500, a: 'cash', cu: 'TWD', sp: '[1,2,3]', _ledgerInbox: {state: 'invalid'}},
    {kind: 'exp', spv: 1, dt: '2026-12-01', tm: '11:00', n: '家樂福', amt: 900, a: 'cash', cu: 'TWD', sp: [1, 2]}
  ];
  const list = f.run('recentActivity(5)');
  assert.deepEqual(list.map(e => e.st).sort(), ['invalid', 'processing']);
  assert.ok(list.every(e => e.src === 'chatgpt' && e.act === 'add'));
  assert.equal(list.find(e => e.st === 'invalid').cnt, 3);
  assert.equal(list.find(e => e.st === 'invalid').m, -500);
});

test('通知面板點擊最近紀錄：依 id 跳到現有日期、合併項目開明細、刪除與未寫入改跳日期提示', async () => {
  const f = fixture();
  f.context.esc = String;
  f.context.money = (v) => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.context.ruleTag = () => '';
  f.context.hiddenInList = () => false;
  const html = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'index.html'), 'utf8');
  const i = html.indexOf('function gkey('), j = html.indexOf('function homeItems(');
  f.run(html.slice(i, j));
  f.S.actlog = [];
  f.run("actSource='claude'");
  const one = {a: 'cash', t: '支出', c: '生活', s: '舊分類', f: 0, d: 0};
  // 單筆新增，之後改日期：仍跳到新日期的同一筆
  await f.run('mutate(' + JSON.stringify([{...one, id: 'r1', n: '茶葉蛋', m: -10, dt: '2026-12-02', tm: '09:49'}]) + ')');
  let e = f.run('recentActivity(5)')[0];
  assert.equal(e.id, 'r1');
  assert.deepEqual({...f.run('actLogTarget(' + JSON.stringify(e) + ')')}, {dt: '2026-12-02', id: 'r1', gk: ''});
  await f.run("mutate([{...S.byId.get('r1'),dt:'2026-12-03'}])");
  e = f.run('recentActivity(5)')[0];
  assert.equal(e.act, 'edit');
  assert.equal(f.run('actLogTarget(' + JSON.stringify(e) + ')').dt, '2026-12-03');
  // 多類別合併（同 g）：開合併明細，未入帳的未來日期也能跳
  const grp = {a: 'cash', t: '收入', c: '薪資', s: '薪資', f: 0, d: 0, dt: '2026-12-04', tm: '08:00', sh: '台塑石化', g: 'g1'};
  await f.run('mutate(' + JSON.stringify([0, 1, 2].map(k => ({...grp, id: 'g1_' + k, n: '項' + k, m: 100}))) + ')');
  e = f.run('recentActivity(5)')[0];
  assert.equal(e.g, 'g1');
  assert.deepEqual({...f.run('actLogTarget(' + JSON.stringify(e) + ')')}, {dt: '2026-12-04', id: 'g1_0', gk: 'g:2026-12-04|g1'});
  // 刪除：不報錯，回傳原日期並標記已刪除
  await f.run("mutate([],['r1'])");
  e = f.run('recentActivity(5)')[0];
  assert.equal(e.act, 'del');
  assert.deepEqual({...f.run('actLogTarget(' + JSON.stringify(e) + ')')}, {dt: '2026-12-03', gone: 'deleted'});
  // 新增紀錄之後被刪掉（點的是舊的「新增」）：同樣提示已刪除
  const added = f.run('recentActivity(5)').find(x => x.id === 'r1' && x.act === 'add');
  assert.equal(f.run('actLogTarget(' + JSON.stringify(added) + ')').gone, 'deleted');
  // 舊版沒有 id 的紀錄：用日期＋品名＋時間找
  const legacy = {act: 'add', dt: '2026-12-04', tm: '08:00', n: '台塑石化', st: 'completed'};
  assert.equal(f.run('actLogTarget(' + JSON.stringify(legacy) + ')').gk, 'g:2026-12-04|g1');
  // ChatGPT 尚未寫入的指令：跳日期並提示尚未寫入
  const pend = {act: 'add', dt: '2026-12-05', n: '全聯', st: 'processing'};
  assert.deepEqual({...f.run('actLogTarget(' + JSON.stringify(pend) + ')')}, {dt: '2026-12-05', gone: 'pending'});
  // 每筆都是可點擊的按鈕
  const out = f.run('recentActivityHTML()');
  assert.equal((out.match(/data-act="act-jump"/g) || []).length, f.run('recentActivity(5)').length);
});

test('通知面板摺疊：預設最近紀錄展開、AI 授權表單收合，狀態記在本機', () => {
  const f = fixture();
  const store = new Map();
  f.context.localStorage = {getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v))};
  f.context.esc = String;
  f.context.money = (v) => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.S.actlog = [];
  assert.equal(f.run("notifFolded('recent')"), false);
  assert.equal(f.run("notifFolded('ai')"), true);
  assert.doesNotMatch(f.run('recentActivityHTML()'), /fold-b stack" hidden/);
  f.run("notifFoldSet('recent',true)");
  f.run("notifFoldSet('ai',false)");
  assert.equal(f.run("notifFolded('recent')"), true);
  assert.equal(f.run("notifFolded('ai')"), false);
  assert.match(f.run('recentActivityHTML()'), /aria-expanded="false"[\s\S]*fold-b stack" hidden/);
  // localStorage 不能用時退回預設，不報錯
  f.context.localStorage = {getItem() {throw new Error('blocked')}, setItem() {throw new Error('blocked')}};
  assert.equal(f.run("notifFolded('ai')"), true);
  f.run("notifFoldSet('ai',false)");
});

function ruleFixture(fs,extra={}) {
  const f=fixture();
  const rule={id:'ib_rule',fq:'M',on:1,done:3,name:'薪資',fs:{kind:'inc',a:'cash',c:'薪資',s:'薪資',n:'薪資',amt:'56632',splits:null,...fs},...extra};
  f.S.rules=[rule];
  const dates=['2025-12-04','2026-01-04','2026-02-04'];
  const recs=dates.map((dt,k)=>({id:'ib_rule_'+k+'_0',a:'cash',t:'收入',c:'薪資',s:'薪資',n:'薪資',dt,m:56632}));
  f.S.recs.push(...recs);recs.forEach(r=>f.S.byId.set(r.id,r));f.D.live=[...recs];
  f.context.ruleOccDate=(r,k)=>dates[k]||'2099-01-01';
  f.context.ruleName=fsx=>fsx.n||'';
  f.context.runRulesCalls=0;
  f.context.runRules=async()=>{f.context.runRulesCalls++};
  return {f,rule,recs};
}

test('updrule 改金額：只重排未到期預排，已入帳歷史不動', async () => {
  const {f,rule}=ruleFixture({});
  await process(f,command({kind:'updrule',n:'薪資',oamt:56632,amt:56636},'claude-amt'));
  assert.equal(rule.fs.amt,'56636');
  assert.equal(rule.done,1);
  assert.equal(f.S.byId.get('ib_rule_0_0').m,56632);
  assert.equal(f.S.byId.get('ib_rule_0_0').x,undefined);
  assert.equal(f.S.byId.get('ib_rule_1_0').x,1);
  assert.equal(f.S.byId.get('ib_rule_2_0').x,1);
  assert.equal(f.context.runRulesCalls,1);
});

test('updrule 只帶 cnt／ov：寫進規則（單期金額與總次數），已入帳紀錄不動', async () => {
  const {f,rule}=ruleFixture({kind:'exp'});
  await process(f,command({kind:'updrule',n:'薪資',cnt:84,ov:'{"84":29886}'},'claude-ov'));
  assert.equal(rule.cnt,84);
  assert.deepEqual({...rule.ov},{84:29886});
  assert.equal(f.S.byId.get('ib_rule_0_0').m,56632);
  assert.equal(rule.fs.amt,'56632');
});

test('updrule 改金額：oamt 對不到、金額無效時不變動', async () => {
  const {f,rule}=ruleFixture({});
  const miss=command({kind:'updrule',n:'薪資',oamt:1,amt:56636},'claude-a');
  await process(f,miss);
  await process(f,command({kind:'updrule',n:'薪資',amt:-5},'claude-b'));
  // 對不到規則時保留指令供核對，不可默默刪除
  assert.equal(miss.ref.deletes,0);
  assert.equal(miss.data()._ledgerInbox.state,'invalid');
  assert.equal(rule.fs.amt,'56632');
  assert.equal(rule.done,3);
  assert.equal(f.context.runRulesCalls,0);
});

test('updrule 改分項金額：依 n 對到唯一一項，總額重算', async () => {
  const {f,rule}=ruleFixture({amt:'300',splits:[{c:'薪資',s:'本薪',n:'本薪',amt:'200'},{c:'薪資',s:'獎金',n:'獎金',amt:'100'}]});
  await process(f,command({kind:'updrule',n:'薪資',sp:JSON.stringify([{n:'本薪',amt:250}])},'claude-sp'));
  assert.deepEqual(rule.fs.splits.map(q=>q.amt),['250','100']);
  assert.equal(rule.fs.amt,'350');
  assert.equal(rule.done,1);
  // 有分項的規則不接受單一 amt
  await process(f,command({kind:'updrule',n:'薪資',amt:999},'claude-sp2'));
  assert.equal(rule.fs.amt,'350');
});

test('updrule 同名多筆週期時取仍在執行的那一筆', async () => {
  const {f,rule}=ruleFixture({});
  const ended={...structuredClone(rule),id:'old_rule',on:0,end:'2025-06-30'};
  f.S.rules.push(ended);
  const doc=command({kind:'updrule',n:'薪資',oamt:56632,amt:56636},'claude-dup');
  await process(f,doc);
  assert.equal(rule.fs.amt,'56636');
  assert.equal(ended.fs.amt,'56632');
  assert.equal(doc.ref.deletes,1);
});

/* ================= 帳務守恆（專案規則：餘額變動、轉帳、分期拆帳都要驗證交易前後總資產守恆） ================= */
function ledger(accounts = [['cash','TWD',5000],['bank','TWD',20000],['usd','USD',100]]) {
  const f = fixture();
  f.S.accts.length = 0;
  for (const [id, cur, init] of accounts) {
    const a = {id, name: id, cur, init};
    f.S.accts.push(a);
    f.D.acct.set(id, a);
  }
  // 依「初始金額＋未刪除明細」算出各帳戶餘額，與 App 的 recompute() 相同算法
  f.balances = () => {
    const bal = new Map(f.S.accts.map(a => [a.id, a.init]));
    for (const r of f.S.recs) if (!r.x) bal.set(r.a, bal.get(r.a) + (r.m || 0) + (r.f || 0) + (r.d || 0));
    return bal;
  };
  f.twdTotal = () => f.S.accts.filter(a => a.cur === 'TWD').reduce((sum, a) => sum + f.balances().get(a.id), 0);
  return f;
}
const assertIntegers = rows => rows.filter(r => !r.x).forEach(r => ['m','f','d'].forEach(k => {
  if (r[k] !== undefined) assert.ok(Number.isInteger(r[k]), `${r.id}.${k}=${r[k]} 不是整數`);
}));

test('金額防呆：台幣四捨五入為整數且正負對稱，外幣保留 2 位，非數字整批拒寫', async () => {
  const f = ledger();
  await f.run(`mutate([
    {id:'a',a:'cash',t:'支出',m:-100.5,f:-0.5,d:0,dt:'2026-01-01'},
    {id:'b',a:'cash',t:'收入',m:100.5,dt:'2026-01-01'},
    {id:'c',a:'usd',t:'支出',m:-12.345,dt:'2026-01-01'},
    {id:'d',a:'bank',t:'支出',m:-12.345,cu:'USD',xr:31.5,dt:'2026-01-01'},
    {id:'e',a:'cash',t:'支出',m:'-88',dt:'2026-01-01'}])`);
  assert.equal(f.S.byId.get('a').m, -101);
  assert.equal(f.S.byId.get('a').f, -1);
  assert.equal(f.S.byId.get('b').m, 101);
  assert.equal(f.S.byId.get('c').m, -12.35);
  assert.equal(f.S.byId.get('d').m, -12.35, '外幣消費以原幣別小數位數保存');
  assert.equal(f.S.byId.get('e').m, -88);
  assert.equal(f.balances().get('cash'), 5000 - 101 - 1 + 101 - 88);
  const before = f.S.recs.length, writes = f.Cloud.writes.length;
  await assert.rejects(f.run("mutate([{id:'ok',a:'cash',m:-1,dt:'2026-01-01'},{id:'bad',a:'cash',m:NaN,dt:'2026-01-01'}])"), /金額不是有效數字/);
  await assert.rejects(f.run("mutate([{id:'inf',a:'cash',m:Infinity,dt:'2026-01-01'}])"), /金額不是有效數字/);
  assert.equal(f.S.recs.length, before, '整批拒寫，連合法的那筆也不寫');
  assert.equal(f.Cloud.writes.length, writes);
  assert.ok(!f.rec.has('ok'));
});

test('守恆：轉帳新增、改金額、軟刪除前後總資產不變，兩側一起排入雲端', async () => {
  const f = ledger();
  const total0 = f.twdTotal(), bal0 = f.balances();
  const rows = f.run("buildRecords0({kind:'tr',a:'bank',a2:'cash',amt:'1000.4',dt:'2026-01-05',tm:'09:00'})");
  await f.run('mutate(' + JSON.stringify(rows) + ')');
  assertIntegers(f.S.recs);
  assert.equal(f.twdTotal(), total0, '轉帳後總資產守恆');
  assert.equal(f.balances().get('bank'), 20000 - 1000);
  assert.equal(f.balances().get('cash'), 5000 + 1000);
  assert.deepEqual(f.Cloud.writes.slice(-2).map(r => r.t), ['轉出', '轉入']);
  const edited = rows.map(r => ({...r, m: Math.sign(r.m) * 2500.5}));
  await f.run('mutate(' + JSON.stringify(edited) + ')');
  assert.equal(f.twdTotal(), total0, '改金額後總資產守恆');
  assert.equal(f.balances().get('bank'), 20000 - 2501);
  await f.run('mutate([],' + JSON.stringify(rows.map(r => r.id)) + ')');
  assert.equal(f.twdTotal(), total0);
  assert.deepEqual([...f.balances()], [...bal0], '軟刪除後各帳戶餘額還原');
  assert.ok(rows.every(r => f.S.byId.get(r.id).x === 1), '刪除只留刪除標記（軟刪除）');
});

test('守恆：轉帳手續費只讓總資產減少手續費金額', async () => {
  const f = ledger();
  const total0 = f.twdTotal();
  const rows = f.run("buildRecords0({kind:'tr',a:'bank',a2:'cash',amt:'3000',fee:'15',dt:'2026-01-05'})");
  await f.run('mutate(' + JSON.stringify(rows) + ')');
  assert.equal(f.twdTotal(), total0 - 15);
});

test('守恆：支出新增、修改、跨月改日期、軟刪除，總資產變動等於明細金額並可完全還原', async () => {
  const f = ledger();
  const total0 = f.twdTotal();
  await f.run("mutate([{id:'x1',a:'cash',t:'支出',c:'生活',s:'舊分類',m:-350,f:0,d:0,dt:'2026-01-31'}])");
  assert.equal(f.twdTotal(), total0 - 350);
  await f.run("mutate([{...S.byId.get('x1'),m:-420}])");
  assert.equal(f.twdTotal(), total0 - 420);
  await f.run("mutate([{...S.byId.get('x1'),dt:'2026-02-01'}])");
  assert.equal(f.twdTotal(), total0 - 420, '跨月改日期不重複扣款');
  const tomb = f.Cloud.writes.find(r => r.id === 'x1' && r.x === 1);
  assert.equal(tomb.dt, '2026-01-31', '舊月份排入刪除標記');
  await f.run("mutate([],['x1'])");
  assert.equal(f.twdTotal(), total0, '軟刪除後餘額還原');
  assert.equal(f.S.byId.get('x1').x, 1);
  assert.equal(f.S.recs.filter(r => r.id === 'x1').length, 1, '記錄保留在帳本中，只標記刪除');
});

test('守恆：台幣分期各期為整數，合計等於原金額（含總額小於期數與有利率）', () => {
  const f = ledger();
  for (const [total, n, rate] of [[100, 60, 0], [5, 12, 0], [9999, 7, 0], [10000, 12, 5], [36000, 24, 12.5]]) {
    const plan = f.run(`amortize(${total},${n},${rate},true)`);
    assert.equal(plan.length, n);
    assert.ok(plan.every(p => Number.isInteger(p.pr) && Number.isInteger(p.int) && p.pr >= 0 && p.int >= 0), `${total}/${n}`);
    assert.equal(plan.reduce((s, p) => s + p.pr, 0), total, `${total}/${n} 本金合計`);
  }
  assert.equal(f.run("wholeCur('cash')"), true);
  assert.equal(f.run("wholeCur('usd')"), false);
});

test('守恆：分期拆帳寫入後，總資產減少的金額等於本金加利息', async () => {
  const f = ledger();
  const total0 = f.twdTotal();
  const plan = f.run('amortize(10000,12,5,true)');
  const rows = plan.flatMap((p, i) => [
    {id:'i'+i, a:'cash', t:'支出', c:'生活', s:'舊分類', m:-p.pr, f:0, d:0, g:'inst', dt:'2026-01-0' + (1 + i % 9)},
    ...(p.int ? [{id:'j'+i, a:'cash', t:'支出', c:'生活', s:'舊分類', m:-p.int, f:0, d:0, g:'inst', dt:'2026-01-0' + (1 + i % 9)}] : [])]);
  await f.run('mutate(' + JSON.stringify(rows) + ')');
  assertIntegers(f.S.recs);
  const paid = plan.reduce((s, p) => s + p.pr + p.int, 0);
  assert.equal(f.twdTotal(), total0 - paid);
  await f.run('mutate([],' + JSON.stringify(rows.map(r => r.id)) + ')');
  assert.equal(f.twdTotal(), total0, '刪除整組分期後還原');
});

test('雲端分批：同一次寫入不拆到兩批，大量同步照舊每批 400 筆', () => {
  const f = ledger();
  const entries = Array.from({length: 401}, (_, i) => ['k' + i, '{}']);
  const call = new Map(entries.map(([k], i) => [k, i < 399 ? 1 : 2]));
  const size = new Map([[1, 399], [2, 2]]);
  const take = f.context.takeBatch(entries, 400, k => call.get(k), c => size.get(c));
  assert.equal(take.length, 401, '跨過 400 筆邊界的轉帳兩側同批送出');
  const bulk = new Map(entries.map(([k]) => [k, 3]));
  assert.equal(f.context.takeBatch(entries, 400, k => bulk.get(k), () => 401).length, 400);
  assert.equal(f.context.takeBatch(entries.slice(0, 10), 400, () => 1, () => 10).length, 10);
});

test('發票重複提醒：同時比對 QR 標記與 inv 欄位，回傳既有那筆的日期與同組合計，不同號碼不誤報', () => {
  const f = fixture();
  vm.runInContext(section('let INV=null;', 'function invoiceDupText('), f.context);
  f.D.live = [
    {id:'q1', a:'cash', dt:'2026-11-30', m:-120, f:0, d:0, tg:'inv:AB12345678', g:'g1', sh:'全家'},
    {id:'q2', a:'cash', dt:'2026-11-30', m:-80, f:0, d:0, tg:'inv:AB12345678', g:'g1', sh:'全家'},
    {id:'c1', a:'cash', dt:'2026-12-01', m:-350, f:0, d:0, inv:'CD-87654321', rv:1, g:'g2', sh:'藥局'},
    {id:'n1', a:'cash', dt:'2026-12-01', m:-99, f:0, d:0, tg:'rcpt'}];
  const qr = f.run("invoiceDup('AB12345678')");
  assert.equal(qr.dt, '2026-11-30');
  assert.equal(qr.amt, 200, '多品項以同組合計顯示');
  assert.equal(f.run("invoiceDup('cd87654321').amt"), 350, 'ChatGPT／Claude 的 inv 欄位也算，忽略大小寫與連字號');
  assert.equal(f.run("invoiceDup('ZZ00000000')"), null);
  assert.equal(f.run("invoiceDup('')"), null);
  assert.equal(f.run("invoiceDup('rcpt')"), null);
  assert.equal(f.run("invNoFromText('電子發票證明聯\\n2026年11-12月\\nAB-12345678\\n隨機碼 1234')"), 'AB12345678');
  assert.equal(f.run("invNoFromText('統編 12345678 總計 200')"), '', '只有數字不視為發票號碼');
});

test('記錄附加欄位：舊資料沒有欄位時 recMeta 推算預設值，軟刪除對應 is_deleted', () => {
  const f = fixture();
  const meta = r => JSON.parse(JSON.stringify(f.context.recMeta(r)));
  assert.deepEqual(meta({id:'old', m:-10}), {invoice_number:null, reconcile_status:'manual', source_type:'manual', raw_ocr_text:null, is_deleted:false});
  assert.deepEqual(meta({id:'qr', tg:'inv:AB12345678'}), {invoice_number:'AB12345678', reconcile_status:'verified', source_type:'screenshot', raw_ocr_text:null, is_deleted:false});
  assert.equal(meta({id:'ocr', tg:'rcpt'}).reconcile_status, 'pending');
  assert.equal(meta({id:'gpt', tg:'chatgpt', inv:'CD87654321', rv:1}).invoice_number, 'CD87654321');
  assert.equal(meta({id:'csv', so:'csv_import'}).source_type, 'csv_import');
  assert.equal(meta({id:'gone', x:1, dt:'2026-01-01'}).is_deleted, true);
  assert.equal(meta({id:'bad', rs:'whatever', so:'fax'}).reconcile_status, 'manual', '不合法的值回到預設');
});

test('記錄附加欄位：新值驗證、原文截斷 2,000 字，編輯保留欄位且 pending 改為 verified', () => {
  const f = fixture();
  const m = f.context.metaFields({inv:'ab-12345678', ocr:'字'.repeat(2500), so:'screenshot', rs:'pending'});
  assert.equal(m.inv, 'AB12345678');
  assert.equal(m.ot.length, 2000);
  assert.deepEqual(Object.keys(f.context.metaFields({inv:'12345678', ocr:'  ', so:'fax', rs:'done'})), []);
  const edited = f.context.carryMeta({inv:'AB12345678', so:'screenshot', rs:'pending', ot:'原文'}, {id:'r', m:-50});
  assert.deepEqual([edited.inv, edited.so, edited.rs, edited.ot], ['AB12345678', 'screenshot', 'verified', '原文']);
  assert.equal(f.context.carryMeta({tg:'rcpt'}, {id:'r'}).rs, 'verified', '舊版掃明細記錄由使用者改過即核對');
  assert.equal(f.context.carryMeta({id:'manual'}, {id:'r'}).rs, undefined, '手動記錄不多存欄位');
});

test('收件匣 exp 帶 inv 與 ocr：多品項只在第一筆存原文，金額合計守恆', async () => {
  const f = fixture();
  const ocr = '全家便利商店\nAB-12345678\n牛奶 60\n麵包 40\n總計 100';
  await process(f, command({kind:'exp', amt:100, a:'cash', c:'生活', s:'舊分類', dt:'2026-01-01', n:'全家', inv:'AB-12345678', ocr,
    sp:JSON.stringify([{c:'生活', s:'舊分類', n:'牛奶', amt:60}, {c:'生活', s:'舊分類', n:'麵包', amt:40}])}, 'shot-split'));
  const rows = f.D.live.filter(r => r.g);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(r => r.inv === 'AB12345678' && r.so === 'screenshot' && r.rs === 'pending'));
  assert.deepEqual(rows.map(r => r.ot === ocr), [true, false], '原文只存一份');
  assert.equal(rows.reduce((s, r) => s + r.m, 0), -100, '分項合計等於原金額');
  await process(f, command({kind:'exp', amt:30, a:'cash', c:'生活', s:'舊分類', dt:'2026-01-01', n:'文字記帳'}, 'plain'));
  const plain = f.D.live.find(r => r.n === '文字記帳');
  assert.ok(!('inv' in plain) && !('ot' in plain) && !('so' in plain), '沒帶欄位的指令不多存');
});

/* ================= 月度彙總 ================= */
function withSummary(f) {
  f.run("var EXP_T=new Set(['支出','手續費','利息','折扣']),INC_T=new Set(['收入','紅利回饋']),DEC={TWD:0,JPY:0,KRW:0};");
  vm.runInContext(section('/* ================= 月度彙總', 'function applyRemoteRecs('), f.context);
  f.S.accts.push({id:'usd', name:'美元', cur:'USD', init:0});
  f.D.acct = new Map(f.S.accts.map(a => [a.id, a]));
  f.sum = ym => JSON.parse(JSON.stringify(f.run(`monthSummary(S.recs,'${ym}')`)));
  return f;
}

test('月度彙總：收支與分類小計正確，轉帳不計入，依幣別分開', async () => {
  const f = withSummary(fixture());
  await f.run(`mutate([
    {id:'e1',a:'cash',t:'支出',c:'飲食',s:'午餐',m:-120,f:0,d:0,dt:'2026-12-01'},
    {id:'e2',a:'cash',t:'支出',c:'飲食',s:'晚餐',m:-200,f:-10,d:0,dt:'2026-12-02'},
    {id:'i1',a:'cash',t:'收入',c:'薪資',s:'月薪',m:50000,f:0,d:0,dt:'2026-12-05'},
    {id:'t1',a:'cash',t:'轉出',c:'轉帳',s:'轉帳',m:-1000,f:0,d:0,k:'p',dt:'2026-12-06'},
    {id:'u1',a:'usd',t:'支出',c:'訂閱',s:'軟體',m:-9.99,f:0,d:0,dt:'2026-12-07'},
    {id:'n1',a:'cash',t:'支出',c:'飲食',s:'午餐',m:-80,f:0,d:0,dt:'2027-01-01'}])`);
  const s = f.sum('2026-12');
  assert.equal(s.ym, '2026-12');
  assert.equal(s.n, 4);
  assert.deepEqual(s.cur.TWD, {exp:330, inc:50000, n:3, ec:{飲食:330}, ic:{薪資:50000}});
  assert.deepEqual(s.cur.USD, {exp:9.99, inc:0, n:1, ec:{訂閱:9.99}, ic:{}});
  assert.equal(f.sum('2027-01').cur.TWD.exp, 80, '只算該月份');
});

test('月度彙總：修改、跨月改日期、軟刪除後重算，結果與從頭計算相同且可完全還原', async () => {
  const f = withSummary(fixture());
  const empty = f.sum('2026-12');
  await f.run("mutate([{id:'e1',a:'cash',t:'支出',c:'飲食',s:'午餐',m:-120,f:0,d:0,dt:'2026-12-01'}])");
  await f.run("mutate([{...S.byId.get('e1'),m:-150}])");
  assert.equal(f.sum('2026-12').cur.TWD.exp, 150);
  await f.run("mutate([{...S.byId.get('e1'),dt:'2026-11-30'}])");
  assert.equal(f.sum('2026-12').n, 0, '移出的月份不再計入');
  assert.equal(f.sum('2026-11').cur.TWD.exp, 150);
  await f.run("mutate([],['e1'])");
  assert.deepEqual(f.sum('2026-11'), {ym:'2026-11', v:1, n:0, cur:{}}, '軟刪除後月度統計還原');
  assert.deepEqual(f.sum('2026-12'), empty);
  assert.deepEqual(f.sum('2026-12'), f.sum('2026-12'), '重算冪等');
});

test('月度彙總與帳戶餘額守恆：當月收支淨額等於非轉帳記錄造成的資產變動', async () => {
  const f = withSummary(fixture());
  const assets = () => f.S.recs.filter(r => !r.x && r.a === 'cash').reduce((s, r) => s + r.m + (r.f || 0) + (r.d || 0), 0);
  const before = assets();
  await f.run(`mutate([
    {id:'a',a:'cash',t:'支出',c:'飲食',s:'午餐',m:-333,f:-7,d:0,dt:'2026-12-01'},
    {id:'b',a:'cash',t:'收入',c:'薪資',s:'月薪',m:1200,f:0,d:0,dt:'2026-12-02'},
    {id:'c',a:'cash',t:'轉出',c:'轉帳',s:'轉帳',m:-500,f:0,d:0,k:'q',dt:'2026-12-03'},
    {id:'d',a:'cash',t:'轉入',c:'轉帳',s:'轉帳',m:500,f:0,d:0,k:'q',dt:'2026-12-03'}])`);
  const s = f.sum('2026-12').cur.TWD;
  assert.equal(assets() - before, s.inc - s.exp);
});

test('月度彙總只在雲端寫入時呼叫，mutate 會標記變動月份（含跨月的舊月份）', async () => {
  const f = fixture();
  const marked = [];
  f.Cloud.markSum = dts => marked.push(...dts);
  await f.run("mutate([{id:'r1',dt:'2026-01-31'}])");
  await f.run("mutate([{id:'r1',dt:'2026-02-01'}])");
  assert.deepEqual(marked, ['2026-01-31', '2026-01-31', '2026-02-01']);
});

/* ================= 自動加值只限電子支付、存款利息（v5.0.1；守恆：利息＝資產增加＝收入增加） ================= */
function withInterest(accounts) {
  const f = ledger(accounts);
  vm.runInContext([
    "var p2=n=>String(n).padStart(2,'0'),ymd=d=>d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate());",
    section('function daysIn(', 'function addMonths('),
    section('function addDays(', 'function dayDiff('),
    'var onActionError=e=>{throw e},render=()=>{};',
    section('/* ================= 自動加值', '/* ---------- 記錄收回')
  ].join('\n'), f.context);
  f.D.acct = new Map(f.S.accts.map(a => [a.id, a]));
  f.today = d => f.run(`TODAY=()=>'${d}'`);
  f.interest = () => f.S.recs.filter(r => !r.x && r.tg === 'interest');
  f.income = () => f.S.recs.filter(r => !r.x && r.t === '收入').reduce((s, r) => s + r.m, 0);
  f.total = () => [...f.balances().values()].reduce((s, v) => s + v, 0);
  return f;
}
// 獨立參考算法：逐日餘額 × 利率 ÷ 365，期末四捨五入並計入下一期本金
function refInterest({init, rate, from, to, isEnd, flows = {}, places = 0}) {
  const out = [];let bal = init, acc = 0;
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 864e5) {
    const d = new Date(t).toISOString().slice(0, 10);
    bal += flows[d] || 0;
    if (bal > 0) acc += bal * rate / 100 / 365;
    if (isEnd(d)) {const k = 10 ** places, m = Math.round(acc * k) / k;acc = 0;if (m > 0) {out.push([d, m]);bal += m}}
  }
  return out;
}
const monthEnd = d => {const [y, m, dd] = d.split('-').map(Number);return dd === new Date(Date.UTC(y, m, 0)).getUTCDate()};

test('利息：每月入帳為收入・利息，總資產增加＝收入增加＝利息合計，重跑不重複', async () => {
  const f = withInterest([['bank','TWD',100000],['cash','TWD',5000]]);
  f.S.accts[0].grp = '銀行';f.S.accts[0].int = {p:'M', h:[['2026-01-01', 1.5, 'M']]};
  f.today('2026-04-02');
  const total0 = f.total(), inc0 = f.income();
  assert.equal(await f.run('runInterest()'), 3);
  const got = f.interest().map(r => [r.dt, r.m]);
  assert.deepEqual(got, refInterest({init:100000, rate:1.5, from:'2026-01-01', to:'2026-04-01', isEnd:monthEnd}));
  assert.deepEqual(got, [['2026-01-31',127],['2026-02-28',115],['2026-03-31',128]]);
  const sumInt = got.reduce((s, [, m]) => s + m, 0);
  assert.equal(f.total() - total0, sumInt, '總資產增加＝利息合計');
  assert.equal(f.income() - inc0, sumInt, '收入增加＝利息合計');
  assert.ok(f.interest().every(r => r.a === 'bank' && r.c === '收入' && r.s === '利息' && r.tm === '23:59'));
  assertIntegers(f.S.recs);
  assert.equal(await f.run('runInterest()'), 0, '重跑不重複');
  // 使用者刪掉 2 月利息 → 不補回；改 3 月金額 → 不覆寫
  await f.run("mutate([{...S.byId.get('int_bank_2026-03-31'),m:200}],['int_bank_2026-02-28'])");
  assert.equal(await f.run('runInterest()'), 0);
  assert.equal(f.S.byId.get('int_bank_2026-03-31').m, 200);
  assert.equal(f.S.byId.get('int_bank_2026-02-28').x, 1);
});

test('利息：每季、期中改利率與存提款，按期複利且期中未結束不入帳', async () => {
  const f = withInterest([['bank','TWD',50000],['cash','TWD',0]]);
  const a = f.S.accts[0];a.grp = '銀行';a.int = {p:'Q', h:[['2026-01-15', 2, 'Q'], ['2026-05-01', 1, 'Q']]};
  await f.run(`mutate([{id:'w',a:'bank',t:'轉出',c:'轉帳',s:'轉帳',m:-20000,k:'k1',dt:'2026-02-10',tm:'10:00'},
    {id:'w2',a:'cash',t:'轉入',c:'轉帳',s:'轉帳',m:20000,k:'k1',dt:'2026-02-10',tm:'10:00'}])`);
  f.today('2026-09-30');   // 9/30 尚未結束 → Q3 不入帳
  const total0 = f.total();
  assert.equal(await f.run('runInterest()'), 2);
  const qEnd = d => monthEnd(d) && +d.slice(5, 7) % 3 === 0;
  // 參考值：兩段利率分開算
  let bal = 50000, acc = 0;const exp = [];
  for (let t = Date.parse('2026-01-15T00:00:00Z'); t <= Date.parse('2026-09-29T00:00:00Z'); t += 864e5) {
    const d = new Date(t).toISOString().slice(0, 10);if (d === '2026-02-10') bal -= 20000;
    acc += bal * (d >= '2026-05-01' ? 1 : 2) / 100 / 365;
    if (qEnd(d)) {const m = Math.round(acc);acc = 0;exp.push([d, m]);bal += m}
  }
  assert.deepEqual(f.interest().map(r => [r.dt, r.m]), exp);
  assert.equal(f.total() - total0, exp.reduce((s, [, m]) => s + m, 0));
  f.today('2026-10-01');
  assert.equal(await f.run('runInterest()'), 1, '季末過後才入帳');
  assert.equal(f.interest().at(-1).dt, '2026-09-30');
});

test('利息：外幣依幣別小數（USD 2 位、JPY 整數），負餘額、封存、利率 0 不計息', async () => {
  const f = withInterest([['usd','USD',1000],['jpy','JPY',1000000],['neg','TWD',-5000],['arch','TWD',100000],['zero','TWD',100000],['card','TWD',100000]]);
  const [usd, jpy, neg, arch, zero, card] = f.S.accts;
  usd.grp = jpy.grp = '外幣';neg.grp = arch.grp = zero.grp = '銀行';card.grp = '信用卡';arch.arch = 1;
  usd.int = {p:'Y', h:[['2026-01-01', 4.2, 'Y']]};jpy.int = {p:'M', h:[['2026-01-01', 0.3, 'M']]};
  for (const a of [neg, arch, card]) a.int = {p:'M', h:[['2026-01-01', 2, 'M']]};
  zero.int = {p:'M', h:[['2026-01-01', 2, 'M'], ['2026-01-01', 0, 'M']]};
  f.today('2027-01-01');
  await f.run('runInterest()');
  const by = id => f.interest().filter(r => r.a === id).map(r => [r.dt, r.m]);
  assert.deepEqual(by('usd'), [['2026-12-31', 42]]);
  assert.deepEqual(by('usd'), refInterest({init:1000, rate:4.2, from:'2026-01-01', to:'2026-12-31', isEnd:d => d.endsWith('12-31'), places:2}));
  assert.deepEqual(by('jpy'), refInterest({init:1000000, rate:0.3, from:'2026-01-01', to:'2026-12-31', isEnd:monthEnd}));
  assert.equal(by('jpy')[0][1], 255);
  assert.deepEqual([by('neg'), by('arch'), by('zero'), by('card')], [[], [], [], []], '負餘額、封存、利率 0、信用卡不計息');
  const usd2 = withInterest([['u','USD',1234.56]]);
  usd2.S.accts[0].grp = '外幣';usd2.S.accts[0].int = {p:'M', h:[['2026-03-01', 1.75, 'M']]};usd2.today('2026-04-01');
  await usd2.run('runInterest()');
  const m = usd2.interest()[0].m;
  assert.equal(m, Math.round(1234.56 * 1.75 / 100 / 365 * 31 * 100) / 100);
  assert.equal(m, 1.83);
});

test('利息設定：改利率追加生效日、同日覆蓋、封存或改類型追加 0，未設定不建立', () => {
  const f = withInterest([['bank','TWD',0]]);
  const a = f.S.accts[0];a.grp = '銀行';
  const form = {'#int-rate': {value: ''}, '#int-p': {value: 'M'}};
  f.context.$ = s => form[s] || null;f.context.evalAmt = v => Number(v);
  f.today('2026-01-10');
  assert.equal(f.run("intRead(S.accts[0],'銀行',false)"), undefined);assert.equal(a.int, undefined);
  form['#int-rate'].value = '1.2';f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual(JSON.parse(JSON.stringify(a.int)), {p:'M', day:0, h:[['2026-01-10', 1.2, 'M', 0]]});
  form['#int-rate'].value = '1.5';form['#int-p'].value = 'Q';f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual(JSON.parse(JSON.stringify(a.int)), {p:'Q', day:0, h:[['2026-01-10', 1.5, 'Q', 0]]}, '同一天改＝覆蓋');
  f.today('2026-03-01');form['#int-rate'].value = '1.7';f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual([...a.int.h.at(-1)], ['2026-03-01', 1.7, 'Q', 0]);
  f.today('2026-04-01');f.run("intRead(S.accts[0],'銀行',true)");
  assert.deepEqual([...a.int.h.at(-1)], ['2026-04-01', 0, 'Q', 0], '封存＝利率 0');
  form['#int-rate'].value = '-1';
  assert.match(f.run("intRead(S.accts[0],'銀行',false)"), /年利率/);
});

test('自動加值：銀行、信用卡等即使舊設定啟用也不再加值且不動舊轉帳，電子支付照常且總資產守恆', async () => {
  const f = withInterest([['bank','TWD',10000],['easy','TWD',50],['cc','TWD',0]]);
  const [bank, easy, cc] = f.S.accts;bank.grp = '銀行';easy.grp = '電子支付';cc.grp = '信用卡';
  cc.al = {on:true, thr:100, amt:500, from:'bank', since:'2026-01-01'};
  // 舊版已替信用卡產生的兩筆重複自動加值（mergeAutoload 以前會合併）→ 必須原樣保留
  const old = [
    {id:'al_cc_x_0_o',a:'bank',t:'轉出',c:'轉帳',s:'信用卡繳款',m:-500,k:'alk_cc_x_0',tg:'autoload',dt:'2026-01-02'},
    {id:'al_cc_x_0',a:'cc',t:'轉入',c:'轉帳',s:'信用卡繳款',m:500,k:'alk_cc_x_0',tg:'autoload',dt:'2026-01-02'},
    {id:'al_cc_x_1_o',a:'bank',t:'轉出',c:'轉帳',s:'信用卡繳款',m:-500,k:'alk_cc_x_1',tg:'autoload',dt:'2026-01-02'},
    {id:'al_cc_x_1',a:'cc',t:'轉入',c:'轉帳',s:'信用卡繳款',m:500,k:'alk_cc_x_1',tg:'autoload',dt:'2026-01-02'}];
  await f.run('mutate(' + JSON.stringify(old) + ')');
  const snap = JSON.stringify(old.map(r => f.S.byId.get(r.id)));
  f.today('2026-01-05');
  await f.run(`mutate([{id:'c1',a:'cc',t:'支出',c:'飲食',s:'午餐',m:-300,dt:'2026-01-03',tm:'12:00'}])`);
  assert.equal(await f.run('runAutoload()'), 0, '信用卡不再自動加值');
  assert.equal(JSON.stringify(old.map(r => f.S.byId.get(r.id))), snap, '既有轉帳原樣保留');
  // 電子支付照常
  easy.al = {on:true, thr:100, amt:500, from:'bank', since:'2026-01-01'};
  await f.run(`mutate([{id:'e1',a:'easy',t:'支出',c:'交通',s:'捷運',m:-30,dt:'2026-01-04',tm:'08:00'}])`);
  const total0 = f.total();
  assert.equal(await f.run('runAutoload()'), 1);
  assert.equal(f.total(), total0, '自動加值是轉帳，總資產守恆');
  assert.equal(f.balances().get('easy'), 50 - 30 + 500);
  // 編輯帳戶時非電子支付會被關閉，改回電子支付不會從舊 since 補算
  f.context.$ = () => ({checked:true, value:'500'});f.context.evalAmt = Number;
  f.run("alRead(S.accts[2],'信用卡')");
  assert.equal(cc.al.on, false);
  assert.equal(f.run('alActive(S.accts[2])'), false);
});

test('利息入帳日：每月 20 號、31 號遇 2 月取月底、每季 20 號，補算與守恆一致', async () => {
  const day = n => d => {const [y, m, dd] = d.split('-').map(Number);const last = new Date(Date.UTC(y, m, 0)).getUTCDate();return dd === Math.min(n, last)};
  const f = withInterest([['bank','TWD',100000],['b31','TWD',100000],['bq','TWD',100000]]);
  const [bank, b31, bq] = f.S.accts;bank.grp = b31.grp = bq.grp = '銀行';
  bank.int = {p:'M', day:20, h:[['2026-01-01', 1.5, 'M', 20]]};
  b31.int = {p:'M', day:30, h:[['2026-01-01', 1.5, 'M', 30]]};
  bq.int = {p:'Q', day:20, h:[['2026-01-01', 2, 'Q', 20]]};
  f.today('2026-04-21');
  const total0 = f.total(), inc0 = f.income();
  await f.run('runInterest()');
  const by = id => f.interest().filter(r => r.a === id).map(r => [r.dt, r.m]);
  assert.deepEqual(by('bank'), refInterest({init:100000, rate:1.5, from:'2026-01-01', to:'2026-04-20', isEnd:day(20)}));
  assert.deepEqual(by('bank').map(x => x[0]), ['2026-01-20','2026-02-20','2026-03-20','2026-04-20']);
  assert.deepEqual(by('b31').map(x => x[0]), ['2026-01-30','2026-02-28','2026-03-30'], '30 號遇 2 月取 2/28');
  assert.deepEqual(by('b31'), refInterest({init:100000, rate:1.5, from:'2026-01-01', to:'2026-04-20', isEnd:day(30)}));
  assert.deepEqual(by('bq'), refInterest({init:100000, rate:2, from:'2026-01-01', to:'2026-04-20', isEnd:d => day(20)(d) && +d.slice(5, 7) % 3 === 0}));
  assert.deepEqual(by('bq').map(x => x[0]), ['2026-03-20']);
  const sumInt = f.interest().reduce((s, r) => s + r.m, 0);
  assert.equal(f.total() - total0, sumInt, '總資產增加＝利息合計');
  assert.equal(f.income() - inc0, sumInt, '收入增加＝利息合計');
  // 期中把入帳日從 20 號改成月底：已入帳的不重複，新期間從上次入帳後接著算
  bank.int = {p:'M', day:0, h:[...bank.int.h, ['2026-04-25', 1.5, 'M', 0]]};
  f.today('2026-05-01');
  assert.equal(await f.run('runInterest()'), 2, '本帳戶 4/30＋30 號帳戶 4/30');
  assert.deepEqual(by('bank').map(x => x[0]).slice(-2), ['2026-04-20','2026-04-30']);
  const exp = refInterest({init:100000, rate:1.5, from:'2026-01-01', to:'2026-04-30', isEnd:d => d < '2026-04-25' ? day(20)(d) : monthEnd(d)});
  assert.deepEqual(by('bank'), exp, '改入帳日前後合計沒有重複或漏算');
});

test('入帳日設定：空白＝月底、31 視同月底、超出範圍提示，改入帳日追加生效日', () => {
  const f = withInterest([['bank','TWD',0]]);
  const a = f.S.accts[0];a.grp = '銀行';
  const form = {'#int-rate': {value: '1'}, '#int-p': {value: 'M'}, '#int-day': {value: ''}};
  f.context.$ = s => form[s] || null;f.context.evalAmt = v => Number(v);
  f.today('2026-01-10');f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual(JSON.parse(JSON.stringify(a.int)), {p:'M', day:0, h:[['2026-01-10', 1, 'M', 0]]});
  f.today('2026-02-01');form['#int-day'].value = '20';f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual([...a.int.h.at(-1)], ['2026-02-01', 1, 'M', 20]);
  f.today('2026-03-01');form['#int-day'].value = '31';f.run("intRead(S.accts[0],'銀行',false)");
  assert.deepEqual([...a.int.h.at(-1)], ['2026-03-01', 1, 'M', 0], '31 號＝月底');
  form['#int-day'].value = '32';
  assert.match(f.run("intRead(S.accts[0],'銀行',false)"), /入帳日/);
  form['#int-day'].value = '2.5';
  assert.match(f.run("intRead(S.accts[0],'銀行',false)"), /入帳日/);
});

test('已判定無效的收件匣指令保留原件，不再進入認領交易', async () => {
  const f = fixture();
  const marker={state:'invalid',token:'example'};
  const invalid=command({kind:'exp',amt:-1,_ledgerInbox:marker},'chatgpt_'+'f'.repeat(36));
  let claims=0;
  invalid.db.runTransaction=()=>{claims++;throw Error('不應再次認領')};
  await process(f,invalid);
  await process(f,invalid);
  assert.equal(claims,0);
  assert.equal(invalid.data()._ledgerInbox,marker);
  assert.equal(invalid.ref.deletes,0);
  assert.equal(f.S.recs.length,0);
});

test('同步中的本機帳本不會把正常的編輯指令標為無效', async () => {
  const f=fixture();
  const doc=command({kind:'edit',n:'測試記錄',dt:'2026-01-01',amt:12});
  const row={id:'r1',n:'測試記錄',dt:'2026-01-01',tm:'10:00',a:'cash',t:'支出',m:-10};
  f.Cloud.localReadError=true;
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox,undefined);
  f.Cloud.localReadError=false;
  f.Cloud.localReceiveBusy=true;
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox,undefined);
  f.Cloud.localReceiveBusy=false;
  f.S.recs=[row];f.S.byId.set(row.id,row);f.context.D.live=[row];
  await process(f,doc);
  assert.equal(f.rec.get(row.id).m,-12);
  assert.equal(f.Cloud.writes.length,1);
});

test('歷史驗證拒絕、領取競爭和暫時離線不再冒充同步故障', () => {
  const issue=vm.runInNewContext(section('function inboxNotificationIssues(', 'function refreshInboxUI(')+';inboxNotificationIssues');
  const base={state:'ok',online:false,inboxConnectionError:true,inboxErr:'暫時離線',
    inboxInvalid:Array.from({length:35},()=>({_ledgerInbox:{state:'invalid'}})),
    inboxSplits:[{_ledgerInbox:{state:'review'}}],label:()=> '測試雲端故障'};
  assert.equal(issue(base),'');
  assert.equal(issue({...base,state:'error'}),'雲端同步：測試雲端故障');
  assert.match(issue({...base,inboxReadDenied:true}),/權限不足/);
  assert.match(issue({...base,inboxWriteDenied:'test-command'}),/權限不足/);
  assert.match(issue({...base,inboxStorageBlocked:true}),/裝置儲存無法使用/);
});

test('首次同步卡住時，通知頁顯示原因；legacy 讀取有逾時保護；同步完成前的指令不處理', () => {
  const issue=vm.runInNewContext(section('function inboxNotificationIssues(', 'function refreshInboxUI(')+';inboxNotificationIssues');
  const out=issue({state:'syncing',stuckReason:()=> '首次同步已等 30 秒：尚未收到雲端月份資料（網路或連線受阻）；完成前不會執行聊天記帳指令'});
  assert.match(out,/首次同步已等 30 秒.*不會執行聊天記帳指令/);
  assert.equal(issue({state:'ok',stuckReason:()=> ''}),'');
  assert.match(html,/months'\)\.get\(\{source:'server'\}\)[^]*?setTimeout\(\(\)=>r\('timeout'\),10000\)/);
  assert.match(html,/stuckReason\(\)\{/);
});

function simulateReceive(f){
  f.context.refreshCloudUI=()=>{};
  let ready,release;
  const started=new Promise(r=>ready=r);
  const held=new Promise(r=>release=r);
  f.context.applyRemoteRecs=async (rows,_,current)=>{
    ready();await held;
    if(!current())return 0;
    await f.DB.putRecs(rows);
    for(const row of rows)f.S.byId.set(row.id,row);
    f.S.recs=[...f.S.byId.values()];f.context.recompute();
    return rows.length;
  };
  f.run('Object.assign(Cloud, {'+section('  queueIncomingRows(rows){','  listenMonths(onErr){')+'})');
  f.context.incoming={id:'r1',n:'測試記錄',dt:'2026-01-01',tm:'10:00',a:'cash',t:'支出',m:-10,u:10};
  return {started,release,run:()=>f.run('Cloud.queueIncomingRows([incoming])')};
}

test('認領途中開始接收別台裝置的記錄，持同一權杖等候，不把合法修改誤判無效',async()=>{
  const f=fixture(),doc=command({kind:'edit',n:'測試記錄',dt:'2026-01-01',amt:12});
  const tx=doc.db.runTransaction.bind(doc.db);
  let claimed,releaseClaim;
  const claimCommitted=new Promise(r=>claimed=r),holdClaim=new Promise(r=>releaseClaim=r);
  let calls=0;
  doc.db.runTransaction=async callback=>{
    const first=++calls===1;
    const result=await tx(callback);
    if(first){claimed();await holdClaim}
    return result;
  };
  const receiving=simulateReceive(f);
  const editing=process(f,doc);
  await claimCommitted;
  const token=doc.data()._ledgerInbox.token;
  const receivingDone=receiving.run();
  await receiving.started;
  releaseClaim();
  await new Promise(r=>setImmediate(r));
  assert.equal(doc.data()._ledgerInbox.state,'processing');
  assert.equal(doc.data()._ledgerInbox.token,token);
  assert.equal(f.Cloud.writes.length,0);
  assert.equal(typeof f.Cloud.inboxReceiveReady,'function','仍在等這批資料存妥');
  receiving.release();
  await receivingDone;
  await editing;
  assert.equal(f.rec.get('r1').m,-12);
  assert.equal(f.Cloud.writes.length,1);
  assert.equal(calls,2,'只認領一次，另一次只提交完成標記');
  await process(f,doc);
  assert.equal(f.Cloud.writes.length,1);
});

test('接收前延後的指令在整批存妥立即恢復，不用等定期查詢',async()=>{
  const f=fixture(),doc=command({kind:'edit',n:'測試記錄',dt:'2026-01-01',amt:12});
  const receiving=simulateReceive(f);
  let calls=0;
  f.Cloud.pollInbox=()=>{calls++;f.run('processInbox([doc])')};
  const receivingDone=receiving.run();
  await receiving.started;
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox,undefined);
  assert.equal(calls,0);
  receiving.release();
  await receivingDone;
  await f.run('inboxBusy');
  assert.equal(calls,1);
  assert.equal(f.rec.get('r1').m,-12);
  assert.equal(f.Cloud.writes.length,1);
});

test('多類別 del／edit 以首頁顯示名稱對到整組，sp 保留送出的整張名稱', async () => {
  const f = fixture();
  f.S.cats.exp.push({n:'醫療',subs:['門診','藥品']},{n:'交通',subs:['計程車']});
  const base = {a:'cash', t:'支出', dt:'2026-01-01', tm:'19:52'};
  await f.run('mutate('+JSON.stringify([
    {...base, id:'A_0', g:'A', c:'醫療', s:'門診', n:'掛號', m:-5, sh:'診所甲'},
    {...base, id:'A_1', g:'A', c:'醫療', s:'藥品', n:'藥', m:-5, sh:'診所甲'},
    {...base, id:'B_0', g:'B', c:'醫療', s:'門診', n:'掛號', m:-5},
    {...base, id:'B_1', g:'B', c:'交通', s:'計程車', n:'車資', m:-5},
    {...base, id:'C_0', g:'C', c:'醫療', s:'門診', n:'門診', m:-5},
    {...base, id:'C_1', g:'C', c:'醫療', s:'門診', n:'門診', m:-5},
  ])+')');
  const doc = command({kind:'del', dt:'2026-01-01', tm:'19:52', a:'cash', n:'多類別'}, 'del-group');
  await process(f, doc);
  assert.equal(doc.ref.deletes, 1);
  assert.ok(f.rec.get('B_0').x && f.rec.get('B_1').x);
  assert.ok(!f.rec.get('A_0').x && !f.rec.get('C_0').x);
  const ed = command({kind:'edit', dt:'2026-01-01', tm:'19:52', a:'cash', n:'診所甲', nn:'新名稱'}, 'edit-group');
  await process(f, ed);
  assert.equal(ed.ref.deletes, 1);
  assert.equal(f.rec.get('A_0').gn, '新名稱');
  assert.equal(f.rec.get('A_1').gn, '新名稱');
  assert.equal(f.rec.get('A_0').n, '掛號');
  // 同名分項（舊資料）以群組名稱一次對到整組
  const dc = command({kind:'del', dt:'2026-01-01', n:'門診'}, 'del-dup');
  await process(f, dc);
  assert.ok(f.rec.get('C_0').x && f.rec.get('C_1').x);
  // 改金額不能套在整組
  const bad = command({kind:'edit', dt:'2026-01-01', n:'新名稱', amt:3}, 'edit-bad');
  await process(f, bad);
  assert.equal(bad.ref.deletes, 0);
  const sp = command({kind:'exp', a:'cash', amt:10, dt:'2026-01-02', tm:'10:00', n:'整張名稱', c:'醫療', s:'門診', os:'0',
    sp:JSON.stringify([{c:'醫療',s:'門診',amt:4,n:'掛號'},{c:'醫療',s:'藥品',amt:6,n:'藥'}])}, 'sp-new');
  await process(f, sp);
  const made = [...f.rec.values()].filter(r => r.id.startsWith('ib_sp-new_'));
  assert.equal(made.length, 2);
  assert.ok(made.every(r => r.gn === '整張名稱'));
});

test('收件匣 del 可刪含折扣行的整組（gid／rid／dt+n），交易前後資產守恆', async () => {
  const f = fixture();
  f.S.cats.exp.push({n:'飲食',subs:['食材']});
  const base = {a:'cash', dt:'2026-01-01', tm:'08:00', c:'飲食', s:'食材'};
  const mk = k => [
    {...base, t:'支出', id:k+'_0', g:'ib_'+k+'_split', n:'日用品', gn:'家樂福'+k, m:-6000},
    {...base, t:'支出', id:k+'_1', g:'ib_'+k+'_split', n:'食品', gn:'家樂福'+k, m:-3160},
    {...base, t:'折扣', id:k+'_2', g:'ib_'+k+'_split', n:'折扣', gn:'家樂福'+k, c:'折扣', s:'折扣', m:1566},
  ];
  await f.run('mutate('+JSON.stringify([...mk('A'),...mk('B'),...mk('C')])+')');
  const total = () => [...f.rec.values()].filter(r => !r.x).reduce((t, r) => t + r.m, 0);
  let b = total();
  await process(f, command({kind:'del', gid:'ib_A_split'}, 'dgid'));
  assert.ok(['A_0','A_1','A_2'].every(i => f.rec.get(i).x) && !f.rec.get('B_0').x);
  assert.equal(total(), b + 7594);
  b = total();
  await process(f, command({kind:'del', rid:'B_2'}, 'drid'));
  assert.ok(f.rec.get('B_2').x && !f.rec.get('B_0').x);
  assert.equal(total(), b - 1566);
  b = total();
  const d = command({kind:'del', dt:'2026-01-01', n:'家樂福C'}, 'dname');
  await process(f, d);
  assert.equal(d.ref.deletes, 1);
  assert.ok(['C_0','C_1','C_2'].every(i => f.rec.get(i).x));
  assert.equal(total(), b + 7594);
});

test('收件匣 del／edit 以 rid／gid 指定：同內容兩組只刪指定那組，且交易前後資產守恆', async () => {
  const f = fixture();
  f.S.cats.exp.push({n:'飲食',subs:['早餐','午餐']});
  const base = {a:'cash', t:'支出', dt:'2026-01-01', tm:'08:00', c:'飲食'};
  const rows = [
    {...base, id:'X_0', g:'ib_X_split', s:'早餐', n:'飯糰', m:-30, p:'專案'},
    {...base, id:'X_1', g:'ib_X_split', s:'午餐', n:'便當', m:-70, p:'專案'},
    {...base, id:'Y_0', g:'ib_Y_split', s:'早餐', n:'飯糰', m:-30},
    {...base, id:'Y_1', g:'ib_Y_split', s:'午餐', n:'便當', m:-70},
    {...base, id:'T_0', g:'T', k:'T', t:'轉出', s:'', n:'轉帳', m:-500},
  ];
  await f.run('mutate('+JSON.stringify(rows)+')');
  const live = () => [...f.rec.values()].filter(r => !r.x);
  const total = () => live().reduce((t, r) => t + r.m, 0);
  // 整組沒有名稱（gn 空白）也能用 gid 刪除；只刪指定那組
  const before = total(), removed = -100;
  const d = command({kind:'del', gid:'ib_Y_split'}, 'del-gid');
  await process(f, d);
  assert.equal(d.ref.deletes, 1);
  assert.ok(f.rec.get('Y_0').x && f.rec.get('Y_1').x);
  assert.ok(!f.rec.get('X_0').x && !f.rec.get('X_1').x);
  assert.equal(total(), before - removed); // 資產只增加被刪掉那組的金額，其餘不變
  // rid 單筆
  const b2 = total();
  const r1 = command({kind:'del', rid:'X_0'}, 'del-rid');
  await process(f, r1);
  assert.ok(f.rec.get('X_0').x && !f.rec.get('X_1').x);
  assert.equal(total(), b2 + 30);
  // 找不到（0 筆）＝無效，不動
  const b3 = total();
  const none = command({kind:'del', rid:'nope'}, 'del-none');
  await process(f, none);
  assert.equal(none.ref.deletes, 0);
  const none2 = command({kind:'del', gid:'nope'}, 'del-none2');
  await process(f, none2);
  assert.equal(none2.ref.deletes, 0);
  // 轉帳成對記錄不能單邊刪（會破壞總資產守恆）
  const tr = command({kind:'del', rid:'T_0'}, 'del-tr');
  await process(f, tr);
  assert.equal(tr.ref.deletes, 0);
  assert.ok(!f.rec.get('T_0').x);
  // rid 與 gid 同時給＝無效
  const both = command({kind:'del', rid:'X_1', gid:'ib_X_split'}, 'del-both');
  await process(f, both);
  assert.equal(both.ref.deletes, 0);
  assert.equal(total(), b3);
  // gid edit：整組可改專案，金額總和不變
  const b4 = total();
  const ed = command({kind:'edit', gid:'ib_X_split', p:'新專案'}, 'edit-gid');
  await process(f, ed);
  assert.equal(ed.ref.deletes, 1);
  assert.equal(f.rec.get('X_1').p, '新專案');
  assert.equal(total(), b4);
  // rid edit 改金額只動指定那筆
  const ea = command({kind:'edit', rid:'X_1', amt:60}, 'edit-rid');
  await process(f, ea);
  assert.equal(f.rec.get('X_1').m, -60);
});

test('群組退款不退海外交易手續費，且退款前後資產守恆（只差手續費）',async()=>{
  const f=fixture();
  const rows=[
    {id:'item',g:'grp',n:'手機殼',m:-89,a:'cash',t:'支出',dt:'2026-11-27',tm:'09:00',o:1},
    {id:'fee',g:'grp',n:'海外交易手續費',m:-1,a:'cash',t:'支出',dt:'2026-11-27',tm:'09:00',o:2}];
  f.S.recs.push(...rows);rows.forEach(r=>f.S.byId.set(r.id,r));f.D.live=[...rows];
  f.D.groups=new Map([['grp',rows]]);
  f.context.raw=r=>r.m;
  const sum=()=>f.S.recs.filter(r=>!r.x).reduce((t,r)=>t+r.m,0);
  const before=sum();
  const args={kind:'revise_record',op:'refund',scope:'group',n:'手機殼',dt:'2026-11-27',tm:'09:00',a:'cash',ga:90,rd:'2026-12-17'};
  const doc=command(args,'chatgpt_'+'f'.repeat(36));
  await process(f,doc);
  assert.equal(doc.data()._ledgerInbox.state,'completed');
  const refunds=[...f.rec.values()];
  assert.deepEqual(refunds.map(r=>r.m),[89]);
  assert.ok(refunds.every(r=>!/手續費/.test(r.n)));
  assert.equal(sum(),before+89);          // 退款只加回商品 89
  assert.equal(sum(),-1);                 // 淨差額＝手續費 1，無憑空增減
});

test('App 編輯畫面的退款只含商品本身金額、排除海外手續費分項',()=>{
  const added=[];let toasts=[];
  const ctx=vm.createContext({EF:null,$:()=>null,uid:()=>'rid',TODAY:()=>'2026-12-17',NOWTM:()=>'10:00',
    evalAmt:Number,money:n=>'$'+n,toast:m=>toasts.push(m),closeSheet(){},render(){},restoreEditorOrigin(){},
    mutate:async rows=>{added.push(...rows)},Date});
  vm.runInContext(section('function isOverseasFee','function shopsFromFeeRows')+
    section('const splitIsDiscount','function spTotal')+
    'var H=({'+section("'ef-refund':","'ef-tpl':").replace(/,\s*$/,'')+'});',ctx);
  const run=async ef=>{added.length=0;toasts=[];ctx.EF=ef;await ctx.H['ef-refund']();return added.slice()};
  return (async()=>{
    // 多類別：商品 89 ＋ 海外手續費 1
    let r=await run({a:'cash',n:'手機殼',_si:-1,splits:[{n:'手機殼',c:'購物',s:'3C',amt:'89'},{n:'海外交易手續費',c:'手續費',s:'手續費',amt:'1'}]});
    assert.deepEqual(r.map(x=>x.m),[89]);assert.equal(r[0].c,'購物');
    // 單筆
    r=await run({a:'cash',n:'手機殼',c:'購物',s:'3C',amt:'89'});assert.deepEqual(r.map(x=>x.m),[89]);
    // 只有手續費那一列：不建退款
    r=await run({a:'cash',n:'海外交易手續費',c:'手續費',s:'手續費',amt:'1'});assert.equal(r.length,0);assert.equal(toasts.length,1);
  })();
});

test('通知紅圈：看過後歸零，只有新出現的 AI 修改才再亮', async () => {
  const f = fixture();
  f.context.esc = String;
  f.context.money = (v) => '$' + v;
  f.context.hasSplitRecords = () => false;
  f.context.cardCycle = () => null;
  f.context.reminderIgnored = () => false;
  f.context.syncReminderNotes = () => [];
  f.S.actlog = [];
  f.S.nseen = {t: 0, k: []};
  f.S.settings.pend = [];
  f.context.DB.putKV = async () => {};
  f.run("actSource='claude'");
  await f.run("mutate([{id:'n1',a:'cash',t:'支出',c:'飲食',s:'早餐',m:-30,f:0,d:0,dt:'2026-12-17',tm:'08:00',n:'紅豆麵包'}])");
  f.run("actSource=''");
  assert.equal(f.run('notifCount()'), 1);
  f.run('markNotifSeen()');
  assert.equal(f.run('notifCount()'), 0, '看過後歸零');
  f.run("actSource='claude'");
  await f.run("mutate([{...S.byId.get('n1'),m:-29}])");
  f.run("actSource=''");
  assert.equal(f.run('notifCount()'), 1, '新的修改再亮');
});

test('rename_all：不限日期改名，只改名稱，總資產（金額與手續費合計）守恆', async () => {
  const f = fixture();
  await f.run(`mutate([
    {id:'a',t:'支出',a:'cash',m:-100,f:0,n:'跨國交易手續費',dt:'2022-03-05'},
    {id:'b',t:'支出',a:'cash',m:-2,n:'跨國交易手續費',dt:'2026-09-01'},
    {id:'c',t:'支出',a:'cash',m:-50,n:'便當',dt:'2026-09-02'},
    {id:'d',t:'支出',a:'cash',m:-1,n:'海外交易手續費',dt:'2026-11-02'}])`);
  f.S.rules = [{id:'r1',name:'跨國交易手續費',fs:{n:'跨國交易手續費',splits:[{n:'跨國交易手續費'},{n:'其他'}]}}];
  const total = () => f.run('S.recs.reduce((s,r)=>s+r.m+(r.f||0),0)');
  const before = await total();
  const doc = command({kind:'rename_all', n:'跨國交易手續費', nn:'海外交易手續費'});
  await process(f, doc);
  assert.equal(doc.ref.deletes, 1);
  assert.equal(await total(), before);
  assert.equal(await f.run("S.recs.filter(r=>r.n==='跨國交易手續費').length"), 0);
  assert.equal(await f.run("S.recs.filter(r=>r.n==='海外交易手續費').length"), 3);
  assert.equal(f.S.byId.get('c').n, '便當');
  assert.equal(f.S.byId.get('a').m, -100);
  const fs = f.S.rules[0].fs;
  assert.equal(fs.n, '海外交易手續費');
  assert.equal(fs.splits[0].n, '海外交易手續費');
  assert.equal(fs.splits[1].n, '其他');
});

test('rename_all：缺欄位或新舊相同會被拒絕保留', async () => {
  const f = fixture();
  for (const data of [{kind:'rename_all', n:'甲'}, {kind:'rename_all', n:'甲', nn:'甲'}]) {
    const doc = command(data);
    await process(f, doc);
    assert.equal(doc.ref.deletes, 0);
  }
});
