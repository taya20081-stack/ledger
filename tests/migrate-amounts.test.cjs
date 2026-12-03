const assert = require('node:assert/strict');
const {test} = require('node:test');
const {plan} = require('../scripts/migrate-amounts.cjs');

const backup = () => ({accts: [{id: 'cash', cur: 'TWD'}, {id: 'usd', cur: 'USD'}], recs: [
  {id: 'ok', a: 'cash', m: -100, f: 0, dt: '2026-01-01', u: 1},
  {id: 'frac', a: 'cash', m: -100.5, f: -0.4, dt: '2026-01-02', u: 5},
  {id: 'usd', a: 'usd', m: -1.005, dt: '2026-01-03', u: 1},
  {id: 'fx', a: 'cash', m: -9.99, cu: 'USD', xr: 31.5, dt: '2026-01-04', u: 1},
  {id: 'gone', x: 1, dt: '2026-01-05', u: 1},
  {id: 'bad', a: 'cash', m: 'abc', dt: '2026-01-06', u: 1}]});

test('遷移 dry-run：只列出小數超過幣別規定的記錄，刪除標記與外幣原幣別不動', () => {
  const r = plan(backup(), 1000);
  assert.deepEqual(r.fixes.map(x => x.after.id), ['frac', 'usd']);
  assert.equal(r.fixes[0].after.m, -101);
  assert.equal(r.fixes[0].after.f, 0);
  assert.equal(r.fixes[0].after.u, 1000, 'u 需大於原值才能以合併匯入覆蓋');
  assert.equal(r.fixes[1].after.m, -1.01);
  assert.deepEqual(r.invalid.map(x => x.id), ['bad'], '無效金額只回報，不自動改');
});

test('遷移可安全重複執行：套用修正後再跑一次為 0 筆', () => {
  const b = backup();
  const first = plan(b, 1000);
  const fixed = new Map(first.fixes.map(x => [x.after.id, x.after]));
  b.recs = b.recs.map(r => fixed.get(r.id) || r);
  assert.equal(plan(b, 2000).fixes.length, 0);
});
