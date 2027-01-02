const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b); };
const code = cut('let alBusy=false', 'function alFields') + '\nconst Cloud={' +
  cut('  queueIncomingRows(rows){', '  listenMonths(onErr){') +
  cut('  autoloadAfterSync(){', '  stop(){') + '};';

// 測試用假資料
function device({decided = true, name = '儲值帳戶'} = {}) {
  const accts = [{id: 'w', name, grp: '電子支付', init: 255, al: {on: true, thr: 100, amt: 300, from: 'bank', since: '2026-11-11'}},
    {id: 'bank', grp: '銀行', init: 10000}];
  const S = {accts, recs: [], byId: new Map()};
  const D = {acct: new Map(accts.map(a => [a.id, a]))};
  const put = rows => { let n = 0; for (const r of rows) { const old = S.byId.get(r.id); if (old && (old.u || 0) >= (r.u || 0)) continue; S.byId.set(r.id, r); n++; } S.recs = [...S.byId.values()]; return n; };
  const timers = [];
  const ctx = vm.createContext({S, D, TODAY: () => '2027-01-02', val: r => r.m, toast() {}, render() {}, onActionError: e => { throw e; },
    setTimeout: fn => timers.push(fn), clearTimeout() {}, refreshCloudUI() {}, scheduleRender() {},
    mutate: async (add = []) => { put(add.map(r => ({...r, u: 2}))); }, applyRemoteRecs: async list => put(list)});
  const Cloud = vm.runInContext(code + '\nCloud', ctx);
  Object.assign(Cloud, {user: {}, q: new Map(), decided});
  const settle = () => new Promise(r => setImmediate(r));
  const sync = async rows => { await Cloud.queueIncomingRows(rows); while (timers.length) { timers.shift()(); await settle(); } };
  const bal = id => accts.find(a => a.id === id).init + S.recs.filter(r => !r.x && r.a === id).reduce((t, r) => t + r.m, 0);
  const total = () => bal('w') + bal('bank');
  const topups = () => S.recs.filter(r => !r.x && r.tg === 'autoload');
  return {S, sync, bal, total, topups, put};
}
const expense = (o = {}) => ({id: 'e1', a: 'w', t: '支出', c: '飲食', s: '午餐', m: -669, dt: '2027-01-01', tm: '14:00', u: 1, ...o});

test('同步收到直寫支出會自動加值，轉帳前後總資產守恆', async () => {
  const d = device();
  const before = d.total() - 669;
  await d.sync([expense()]);
  assert.equal(d.topups().length, 2);
  assert.equal(d.bal('w'), 186);
  assert.equal(d.bal('bank'), 9400);
  assert.equal(d.total(), before);
});

test('重複同步與另一台裝置回傳同一筆加值都不會重複', async () => {
  const a = device(), b = device();
  await a.sync([expense()]);
  await a.sync([expense()]);
  await b.sync([expense()]);
  await a.sync(b.topups().map(r => ({...r, u: 3})));
  assert.equal(a.topups().length, 2);
  assert.equal(a.bal('w'), 186);
  assert.equal(a.total(), 10255 - 669);
});

test('使用者刪掉的加值不會因同步補回', async () => {
  const d = device();
  await d.sync([expense()]);
  await d.sync(d.topups().map(r => ({...r, x: true, u: 5})));
  await d.sync([expense({u: 6})]);
  assert.equal(d.topups().length, 0);
  assert.equal(d.total(), 10255 - 669);
});

test('首次對帳完成前不加值', async () => {
  const d = device({decided: false});
  await d.sync([expense()]);
  assert.equal(d.topups().length, 0);
});

test('LINE Pay 先補差額再儲值，總資產守恆', async () => {
  const d = device({name: 'Line Pay Money'});
  await d.sync([expense()]);
  assert.equal(d.topups().length, 2);
  assert.equal(d.bal('w'), 300);
  assert.equal(d.bal('bank'), 10000 - 714);
  assert.equal(d.total(), 10255 - 669);
  await d.sync([expense({u: 9})]);
  assert.equal(d.total(), 10255 - 669);
  assert.equal(d.bal('w'), 300);
});

test('LINE Pay 餘額未透支時照舊按加值金額', async () => {
  const d = device({name: 'LINE Pay Money'});
  await d.sync([expense({m: -200})]);
  assert.equal(d.bal('w'), 355);
  assert.equal(d.total(), 10255 - 200);
});
