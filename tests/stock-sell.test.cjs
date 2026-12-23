const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const cut = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
const src = [cut('function validTradeShares', 'function isRetainedInbox'), cut('const HOLD_FROM', 'setInterval(()=>{if(S.ready'),
  cut('function fmtSh', '/* ---------- 存錢目標')].join('\n');

// 測試用假資料
const PRICE = 100;
function setup({today = '2027-01-10', hold = [{id: 'h', pf: '我的', code: '9999', name: '測試科技', sh: 100}]} = {}) {
  const S = {ready: true, byId: new Map(), settings: {hold, hlog: {}}};
  const D = {live: []};
  const msgs = [];
  const PX = {d: '2027-01-05', p: {'9999': ['測試科技', PRICE], AAAA: ['Test', 10, 'USD']}};
  const ctx = vm.createContext({S, D, PX, TODAY: () => today, saveKV: async () => {}, toast: m => msgs.push(m), render: () => {},
    fetchPriceTable: async () => null, rateOf: c => c === 'USD' ? 30 : 1, curOf: r => r.cu || 'TWD', uid: () => 'n' + S.settings.hold.length});
  vm.runInContext(src, ctx);
  const set = async (...recs) => { D.live = recs; S.byId = new Map(recs.map(r => [r.id, r])); await vm.runInContext('holdSync()', ctx); };
  const sh = (pf = '我的') => S.settings.hold.find(h => h.pf === pf && h.code === '9999')?.sh;
  return {S, set, sh, msgs};
}
const sale = (o = {}) => ({id: 's1', t: '收入', c: '收入', s: '股票出售', n: '9999測試科技 10股', m: 1000, dt: '2027-01-05', tm: '10:00', ...o});
const buy = (o = {}) => ({id: 'b1', t: '支出', c: '投資', s: '股票', n: '9999測試科技', m: -1000, dt: '2027-01-05', tm: '09:00', hsc: '9999', hsq: 10, hsa: 1000, ...o});

test('賣出扣股且總資產守恆（現金＋持股市值）', async () => {
  const x = setup();
  const before = 0 + x.sh() * PRICE;
  await x.set(sale());
  assert.equal(x.sh(), 90);
  assert.equal(sale().m + x.sh() * PRICE, before);
});

test('重複同步不重複扣；改股數重算；刪除加回，總資產守恆', async () => {
  const x = setup();
  await x.set(sale()); await x.set(sale());
  assert.equal(x.sh(), 90);
  await x.set(sale({n: '9999測試科技 30股', m: 3000}));
  assert.equal(x.sh(), 70);
  assert.equal(3000 + x.sh() * PRICE, 100 * PRICE);
  await x.set();
  assert.equal(x.sh(), 100);
});

test('沒寫股數用收盤價推估（隔日才扣）', async () => {
  const same = setup({today: '2027-01-05'});
  await same.set(sale({n: '9999測試科技'}));
  assert.equal(same.sh(), 100);
  const x = setup();
  await x.set(sale({n: '9999測試科技'}));
  assert.equal(x.sh(), 90);
  assert.equal(1000 + x.sh() * PRICE, 100 * PRICE);
  assert.match(x.msgs[0], /推估/);
});

test('不扣到 0 以下，刪除只加回實際扣掉的股數', async () => {
  const x = setup({hold: [{id: 'h', pf: '我的', code: '9999', name: '測試科技', sh: 4}]});
  await x.set(sale());
  assert.equal(x.sh(), 0);
  await x.set();
  assert.equal(x.sh(), 4);
});

test('名稱只寫股名、股數寫在備註也能扣；專案名稱對到組合', async () => {
  const x = setup({hold: [{id: 'a', pf: '我的', code: '9999', name: '測試科技', sh: 50}, {id: 'b', pf: '乙組', code: '9999', name: '測試科技', sh: 50}]});
  await x.set(sale({n: '測試科技', ds: '10股', p: '乙組'}));
  assert.deepEqual([x.sh(), x.sh('乙組')], [50, 40]);
});

test('不回溯舊紀錄、股利不扣、未來日期不扣', async () => {
  const x = setup();
  await x.set(sale({dt: '2026-12-23'}), sale({id: 's2', s: '股票現金股利'}), sale({id: 's3', dt: '2027-02-01'}));
  assert.equal(x.sh(), 100);
});

test('晚於核對時間才扣', async () => {
  const x = setup({hold: [{id: 'h', pf: '我的', code: '9999', name: '', sh: 100, asOf: '2027-01-06T00:00'}]});
  await x.set(sale());
  assert.equal(x.sh(), 100);
});

test('先買後賣依時間順序計算；紀錄改成非賣出會加回', async () => {
  const x = setup({hold: [{id: 'h', pf: '我的', code: '9999', name: '', sh: 0}]});
  await x.set(sale(), buy());
  assert.equal(x.sh(), 0);
  await x.set(sale({s: '其它'}), buy());
  assert.equal(x.sh(), 10);
});

test('賣光後刪掉持股，只寫股名的賣出紀錄不會把持股加回來', async () => {
  const x = setup({hold: [{id: 'h', pf: '我的', code: '9999', name: '測試科技', sh: 10}]});
  await x.set(sale({n: '測試科技 10股'}));
  x.S.settings.hold.length = 0;
  await x.set(sale({n: '測試科技 10股'}));
  assert.equal(x.S.settings.hold.length, 0);
});
