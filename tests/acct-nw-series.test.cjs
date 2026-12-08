const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const html = readFileSync(__dirname + '/../index.html', 'utf8');
const a = html.indexOf('function acctNwSeries'), b = html.indexOf('/* 帳戶頁組合圖');
assert.ok(a >= 0 && b > a);
const ctx = {};
vm.runInNewContext(html.slice(a, b) + ';this.series=acctNwSeries;this.scale=acctNwScale', ctx);
const rate = c => c === 'USD' ? 30 : 1, val = r => r.m + (r.f || 0);
const accts = [{id: 'cash', init: 1000, cur: 'TWD'}, {id: 'bank', init: 5000, cur: 'TWD'}, {id: 'usd', init: 100, cur: 'USD'}, {id: 'old', init: 999, cur: 'TWD', arch: 1}];
// D.live 為新到舊；轉帳＝兩筆金額相反的記錄（含手續費 f 另計為支出）
const live = [
  {a: 'bank', dt: '2026-12-05', m: 700},
  {a: 'cash', dt: '2026-12-03', m: 500},
  {a: 'bank', dt: '2026-12-03', m: -500},
  {a: 'cash', dt: '2026-11-20', m: -300},
  {a: 'usd', dt: '2026-11-10', m: 10},
  {a: 'cash', dt: '2026-12-20', m: -9999}, // 未來記錄不計入
];
live.sort((x, y) => y.dt < x.dt ? -1 : 1);
const bks = [{to: '2026-10-31'}, {to: '2026-11-30'}, {to: '2026-12-31'}];
const series = (l = live) => Array.from(ctx.series(bks, '2026-12-08', accts, l, rate, r => r.a === 'usd' ? 'USD' : 'TWD', val));

test('淨資產序列：期初、各期末與未來記錄', () => {
  assert.deepEqual(series(), [1000 + 5000 + 3000, 9000 - 300 + 300, 9000 + 700]);
});
test('資產守恆：轉帳前後各期淨資產不變', () => {
  const base = series(), withTr = series([...live,
    {a: 'bank', dt: '2026-11-15', m: -400}, {a: 'cash', dt: '2026-11-15', m: 400}]);
  assert.deepEqual(withTr, base);
});
test('資產守恆：期末淨資產＝期初＋全部已發生收支（排除封存帳戶）', () => {
  const init = accts.filter(x => !x.arch).reduce((s, x) => s + x.init * rate(x.cur), 0);
  const flow = live.filter(r => r.dt <= '2026-12-08').reduce((s, r) => s + val(r) * (r.a === 'usd' ? 30 : 1), 0);
  assert.equal(series().at(-1), init + flow);
});
test('右軸刻度：整數、涵蓋全部資料、與左軸同格數', () => {
  for (const nw of [[-1500000, -1200000, -1470000], [100, 100], [0, 3], [1157000, 1250000], [-5, 7, 3]]) {
    for (const ng of [3, 4, 5]) {
      const s = ctx.scale(nw, ng);
      assert.ok(Number.isInteger(s.lo) && Number.isInteger(s.st) && s.st >= 1);
      assert.ok(s.lo <= Math.min(...nw) && s.hi >= Math.max(...nw) && s.hi === s.lo + ng * s.st);
    }
  }
});
