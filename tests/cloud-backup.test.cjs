// 雲端單份備份：打包／校驗、以備份取代（總資產守恆）、還原前保留與退回、雲端 batch 覆蓋。全部用假資料與假 Firestore。
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const start = html.indexOf('/* ================= 雲端單份備份');
const stop = html.indexOf('async function importMoze(', start);
assert.ok(start > 0 && stop > start);
const SRC = html.slice(start, stop);

function fakeFirestore() {
  const docs = new Map();
  let failCommit = false, commits = 0;
  const ref = path => ({path, async get() {const v = docs.get(path);return {exists: v !== undefined, data: () => v}}});
  const db = {
    docs, get commits() {return commits}, set failCommit(v) {failCommit = v},
    batch() {
      const ops = [];
      return {set(r, d) {ops.push(['set', r.path, d])}, delete(r) {ops.push(['del', r.path])},
        async commit() {if(failCommit)throw Object.assign(new Error('x'), {code: 'unavailable'});commits++;
          for(const [op, p, d] of ops)op === 'set' ? docs.set(p, {...d}) : docs.delete(p)}};
    }
  };
  const base = {collection: c => ({doc: id => ref(c + '/' + id)})};
  return {db, base};
}

function load({synced = true} = {}) {
  const fs = fakeFirestore();
  const idb = new Map(),disk=new Map();let fault=null;
  const S = {recs: [], byId: new Map(), accts: [], cats: {exp: [], inc: [], u: 0}, budgets: {total: 0, cats: {}, u: 0},
    rules: [], tpls: [], rates: {r: {}, u: 0}, sellers: {}, settings: {theme: 'dark', lastBackup: 5, u: 0}, kvu: {}, stack: [], view: 'more'};
  const D = {live: []};
  const pushed = [];
  const Cloud = {online: true, state: 'ok', bkMeta: null, db: fs.db, base: () => fs.base,
    pushRecs(rows) {pushed.push(...rows)}, markSum() {}, pushKV(){},decided:true,user:{uid:'test'}};
  const ctx = {
    S, D, Cloud, LOCAL_SETTINGS: ['theme', 'lastA', 'lastBackup', 'sample'],
    TODAY: () => '2026-12-03', val: r => r.m + (r.f || 0) + (r.d || 0),
    synced: () => synced, ensureCatsFor() {}, localWrite:(work)=>work(),queueRecordWrite:work=>Promise.resolve().then(work), recompute() {D.live = S.recs.filter(r => !r.x)},
    async saveKV() {}, scheduleRender() {}, render() {}, toast(m) {ctx.toasts.push(m)}, toasts: [],
    showBusy() {}, hideBusy() {}, esc: String, confirmAnswer: true, async askConfirm() {return ctx.confirmAnswer},
    backupObj: () => ({app: 'passbook-ledger', ver: 1, exported: new Date().toISOString(), accts: S.accts, cats: S.cats, budgets: S.budgets,
      rules: S.rules, tpls: S.tpls, rates: S.rates, sellers: S.sellers, settings: {...S.settings}, recs: S.recs}),
    DB: {mem: false, async putRecs() {}, async run(stores,fn) {
      const records=new Map(disk),settings=new Map(idb),requests=[];
      const tx={abort(){throw Error('aborted')},objectStore(n){
        if(n==='rec')return {clear(){records.clear()},put(v){records.set(v.id,structuredClone(v));if(fault==='rec')throw Error('test rejection');}};
        return {put(v,key){settings.set(key,structuredClone(v));if(fault===key)throw Error('test rejection')},
          get(key){const req={result:settings.get(key)};requests.push(req);return req}};
      }};
      fn(tx);for(const r of requests)r.onsuccess?.();
      disk.clear();records.forEach((v,k)=>disk.set(k,v));idb.clear();settings.forEach((v,k)=>idb.set(k,v));
    }, async putKV(k, v) {idb.set(k, structuredClone(v))}, async getKV(k) {return idb.get(k)}},
    firebase: {firestore: {Blob: {fromUint8Array: u8 => ({u8, toUint8Array() {return this.u8}})}}},
    document: {addEventListener() {}, visibilityState: 'visible'}, window: {APP_VER: 'test'},
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream,
    Uint8Array, Promise, setTimeout, clearTimeout, structuredClone, JSON, Math, Map, Set, Date, Error, Object, Array, String, Number
  };
  vm.createContext(ctx);
  const api = vm.runInContext(SRC + ';({BK,packBackup,unpackBackup,assetTotals,sameTotals,backupReplaceState,applyBackupReplace,restoreFrom,cloudBackup,cloudRestore,bkUndo,bkSub})', ctx);
  return {...api, S, D, Cloud, fs, idb,disk,pushed,ctx,setFault:name=>{fault=name}};
}

// 假資料：台幣＋美元帳戶、收支、轉帳（轉出／轉入成對）、手續費、未來預排、刪除標記
function dataset(seed) {
  const accts = [{id: 'cash', init: 1000, cur: 'TWD'}, {id: 'bank', init: 50000, cur: 'TWD'}, {id: 'usd', init: 100.5, cur: 'USD'}];
  const recs = [];
  for(let i = 0; i < 300; i++) {
    const dt = '2026-' + String(1 + (i % 11)).padStart(2, '0') + '-' + String(1 + (i % 27)).padStart(2, '0');
    recs.push({id: 'e' + i, a: i % 2 ? 'cash' : 'bank', t: '支出', c: '飲食', m: -(10 + ((i * seed) % 500)), dt, tm: '12:00', u: 1000 + i});
    if(i % 10 === 0) {
      recs.push({id: 't' + i + 'o', a: 'bank', t: '轉出', m: -2000, f: -15, k: 'k' + i, dt, u: 2000 + i});
      recs.push({id: 't' + i + 'i', a: 'cash', t: '轉入', m: 2000, k: 'k' + i, dt, u: 2000 + i});
    }
  }
  recs.push({id: 'usd1', a: 'usd', t: '收入', m: 12.34, dt: '2026-11-30', u: 9});
  recs.push({id: 'future', a: 'bank', t: '支出', m: -999, dt: '2027-01-05', u: 9});
  recs.push({id: 'gone', x: 1, dt: '2026-05-01', u: 9});
  return {accts, recs};
}
const backupOf = d => ({app: 'passbook-ledger', ver: 1, accts: structuredClone(d.accts), cats: {exp: [], inc: [], u: 1}, budgets: {total: 0, cats: {}, u: 1},
  rules: [], tpls: [], rates: {r: {USD: 30}, u: 1}, sellers: {}, settings: {theme: 'light', lastBackup: 1, u: 1}, recs: structuredClone(d.recs)});
function setState(t, d) {t.S.accts = structuredClone(d.accts);t.S.recs = structuredClone(d.recs);t.S.byId = new Map(t.S.recs.map(r => [r.id, r]));t.ctx.recompute()}

test('打包後分塊、gzip 壓縮，解開後 SHA-256 一致；缺塊或改一個位元組都拒絕', async () => {
  const t = load();
  const json = JSON.stringify(backupOf(dataset(7)));
  const pk = await t.packBackup(json, 4000);
  assert.equal(pk.enc, 'gzip');
  assert.ok(pk.gz < pk.sz / 3, `壓縮後 ${pk.gz} bytes，原始 ${pk.sz} bytes`);
  assert.ok(pk.parts.length > 1 && pk.parts.every(p => p.length <= 4000));
  const meta = {n: pk.parts.length, enc: pk.enc, gz: pk.gz, h: pk.h};
  assert.equal(JSON.stringify(await t.unpackBackup(meta, pk.parts)), json);
  await assert.rejects(t.unpackBackup(meta, pk.parts.slice(1)), /不完整/);
  const bad = pk.parts.map(p => p.slice());bad[0][20] ^= 1;
  await assert.rejects(t.unpackBackup(meta, bad));
});

test('雲端同步中以備份取代：總資產（各幣別）與筆數和備份一致，相同記錄不重傳', async () => {
  const t = load();
  const cur = dataset(7), bk = backupOf(dataset(3));
  cur.recs.push({id: 'extra', a: 'cash', t: '支出', m: -321, dt: '2026-12-01', u: 5}); // 備份裡沒有 → 刪除標記
  bk.recs.push({id: 'bkonly', a: 'usd', t: '支出', m: -1.5, dt: '2026-12-02', u: 3});     // 只在備份 → 新增
  setState(t, cur);
  const before = t.assetTotals(t.S.accts, t.S.recs);
  const want = t.assetTotals(bk.accts, bk.recs);
  assert.notDeepEqual({...before}, {...want});
  const unchanged = t.S.recs.find(r => r.id === 'usd1');
  await t.applyBackupReplace(bk);
  assert.ok(t.sameTotals(t.assetTotals(t.S.accts, t.S.recs), want));
  assert.equal(t.D.live.length, bk.recs.filter(r => !r.x).length);
  assert.equal(t.S.recs.find(r => r.id === 'usd1'), unchanged, '內容相同的記錄保持原物件');
  assert.ok(!t.pushed.some(r => r.id === 'usd1'), '內容相同的記錄不上傳');
  assert.ok(t.pushed.some(r => r.id === 'extra' && r.x === 1));
  assert.ok(t.pushed.filter(r => !r.x).every(r => r.u > 1e12), '改動的記錄 u 調到最新，雲端以備份為準');
  assert.equal(t.S.settings.theme, 'dark', '主題等本機設定保留');
  assert.equal(t.S.settings.lastBackup, 5);
});

test('未登入雲端時以備份取代：總資產守恆、不留刪除標記', async () => {
  const t = load({synced: false});
  setState(t, dataset(5));
  const bk = backupOf(dataset(11));
  await t.applyBackupReplace(bk);
  assert.ok(t.sameTotals(t.assetTotals(t.S.accts, t.S.recs), t.assetTotals(bk.accts, bk.recs)));
  assert.equal(t.S.recs.length, bk.recs.length);
});

test('還原前自動保留，「回到還原前」後總資產回到原值', async () => {
  const t = load();
  setState(t, dataset(5));
  const orig = t.assetTotals(t.S.accts, t.S.recs), origN = t.D.live.length;
  const bk = backupOf(dataset(13));
  await t.restoreFrom(bk, true);
  assert.ok(t.sameTotals(t.assetTotals(t.S.accts, t.S.recs), t.assetTotals(bk.accts, bk.recs)));
  assert.ok(t.idb.get('prerestore')?.b?.length > 0, '還原前狀態存到本機');
  await t.bkUndo();
  assert.ok(t.sameTotals(t.assetTotals(t.S.accts, t.S.recs), orig));
  assert.equal(t.D.live.length, origN);
  assert.equal(t.idb.get('prerestore'), null);
});

test('損壞備份重複 ID：替換前拒絕，保留目前帳目與還原點', async () => {
  const t=load();setState(t,dataset(5));
  const orig=t.assetTotals(t.S.accts,t.S.recs), old=t.S.recs;
  const bk=backupOf(dataset(9));bk.recs.push({...bk.recs[0]});
  await assert.rejects(t.restoreFrom(bk,true),/ID 重複/);
  assert.equal(t.S.recs,old);assert.ok(t.sameTotals(t.assetTotals(t.S.accts,t.S.recs),orig));
  assert.equal(t.idb.has('prerestore'),false);assert.equal(t.pushed.length,0);
});

test('清空後中途拒寫設定，整批回滾、保留先前還原點、不推上雲端', async()=>{
  for(const synced of [true,false]){
    const t=load({synced});setState(t,dataset(5));
    for(const r of t.S.recs)t.disk.set(r.id,structuredClone(r));
    t.idb.set('prerestore',{previous:true});
    t.idb.set('cats',{old:true});
    const old=t.S.recs;
    t.setFault('settings');
    await assert.rejects(t.restoreFrom(backupOf(dataset(9)),true),/test/);
    assert.equal(t.S.recs,old);
    assert.deepEqual(t.disk.get('e10'),old.find(x=>x.id==='e10'));
    assert.deepEqual(t.idb.get('cats'),{old:true});
    assert.deepEqual(t.idb.get('prerestore'),{previous:true});
    assert.equal(t.pushed.length,0);
  }
});

test('雲端備份覆蓋同一份：多出來的舊塊刪掉、bkmeta 與塊同一批寫入；還原後與備份一致', async () => {
  const t = load();
  setState(t, dataset(5));
  t.fs.db.docs.set('backup/c7', {u: 1}); t.fs.db.docs.set('kv/bkmeta', {u: 1, n: 8});
  assert.equal(await t.cloudBackup(false), true, String(t.ctx.toasts));
  const meta = t.fs.db.docs.get('kv/bkmeta');
  assert.equal(meta.n, 1);
  assert.ok(!t.fs.db.docs.has('backup/c7'), '舊塊已刪');
  assert.equal(t.fs.db.docs.get('backup/c0').u, meta.u);
  assert.equal(t.bkSub(), '上次備份：' + new Date(meta.u).toLocaleString('zh-TW', {hour12: false}), '「更多」與備份頁時間同一來源');
  const want = t.assetTotals(t.S.accts, t.S.recs), wantN = t.D.live.length;
  // 資料變了以後從雲端還原
  setState(t, dataset(17));
  await t.cloudRestore();
  assert.ok(t.sameTotals(t.assetTotals(t.S.accts, t.S.recs), want));
  assert.equal(t.D.live.length, wantN);
  assert.ok(t.ctx.toasts.at(-1).includes('總資產與備份一致'));
});

test('自動備份：內容沒變就不上傳；記錄少超過 20% 不自動覆蓋；上傳失敗保留舊備份並提示', async () => {
  const t = load();
  setState(t, dataset(5));
  await t.cloudBackup(false);
  const n0 = t.fs.db.commits, meta0 = t.fs.db.docs.get('kv/bkmeta');
  assert.equal(await t.cloudBackup(true), true);
  assert.equal(t.fs.db.commits, n0, '沒變不寫');
  t.S.recs = t.S.recs.slice(0, 100);t.ctx.recompute();
  assert.equal(await t.cloudBackup(true), false);
  assert.match(t.BK.warn, /未自動覆蓋/);
  t.fs.db.failCommit = true;
  assert.equal(await t.cloudBackup(false), false);
  assert.deepEqual(t.fs.db.docs.get('kv/bkmeta'), meta0, '失敗時雲端仍是上一份');
  assert.match(t.ctx.toasts.at(-1), /雲端備份失敗：無法連線到雲端/);
  assert.match(t.bkSub(), /雲端備份失敗/);
});

test('取消確認不會動到資料', async () => {
  const t = load();
  setState(t, dataset(5));
  await t.cloudBackup(false);
  setState(t, dataset(9));
  const snap = JSON.stringify(t.S.recs);
  t.ctx.confirmAnswer = false;
  await t.cloudRestore();
  assert.equal(JSON.stringify(t.S.recs), snap);
  assert.equal(t.idb.get('prerestore'), undefined);
});

test('台灣午夜、中午是獨立時段；已備份則等下一時段，重新上線只補最新一次', async () => {
  const t = load();
  let callback, delay, uploads = [];
  t.ctx.setTimeout = (fn, ms) => {callback = fn;delay = ms;return 1};
  t.ctx.clearTimeout = () => {callback = null};
  const at = iso => Date.parse(iso);
  let now=at('2026-12-05T11:59:59+08:00');
  t.ctx.Date = {now: () => now};
  t.ctx.cloudBackup = async (auto,slot) => {assert.equal(auto,true);uploads.push(slot);return true};
  const trigger = vm.runInContext('bkAutoSoon', t.ctx);
  const slot = vm.runInContext('bkSlot', t.ctx);
  const midnight=at('2026-12-05T00:00:00+08:00'), noon=at('2026-12-05T12:00:00+08:00');
  assert.equal(slot(midnight-1),midnight-12*3600e3);
  assert.equal(slot(midnight),midnight);
  assert.equal(slot(noon-1),midnight);
  assert.equal(slot(noon),noon);
  t.Cloud.bkMeta = {u:midnight+60000};
  trigger();assert.equal(delay,1000);
  now=noon;await callback();
  assert.deepEqual(uploads,[noon]);
  assert.equal(delay,12*3600e3);
  trigger();assert.equal(delay,12*3600e3);
  t.ctx.document.visibilityState = 'hidden';
  trigger();assert.equal(callback,null);
  t.ctx.document.visibilityState = 'visible';
  t.Cloud.online = false;
  trigger();assert.equal(callback,null);
  t.Cloud.online = true;
  now=at('2026-12-07T14:00:00+08:00');
  trigger();assert.equal(delay,20000);
  now+=delay;await callback();
  assert.deepEqual(uploads,[noon,at('2026-12-07T12:00:00+08:00')]);
});

test('同一時段另一台已備份時不覆寫，手動備份仍可使用', async () => {
  const t=load();
  setState(t,dataset(5));
  const since=Date.now()-3600e3;
  const recent={u:since+1,n:1,live:t.D.live.length};
  t.fs.db.docs.set('kv/bkmeta',recent);
  assert.equal(await t.cloudBackup(true,since),true);
  assert.equal(t.fs.db.commits,0);
  assert.deepEqual(t.Cloud.bkMeta,recent);
  assert.equal(await t.cloudBackup(false),true);
  assert.equal(t.fs.db.commits,1);
});
