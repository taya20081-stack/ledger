const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const start = html.indexOf('const STAT_TYPE_ORDER');
const stop = html.indexOf('function statScope', start);
assert.ok(start > 0 && stop > start);
const ctx = {};
vm.createContext(ctx);
vm.runInContext(html.slice(start, stop) + ';this.api={statTypeRows,statTypeItems,statRankRows,statCompareRows,statChange}', ctx);
const {statTypeRows, statTypeItems, statRankRows, statCompareRows, statChange} = ctx.api;
const sum = list => list.reduce((a, x) => a + x, 0);

// 測試用假資料：支出／收入／轉帳（含手續費）／餘額調整。轉出 m 為負、f 為手續費（負）
const raw = [
  {t: '支出', m: -1200}, {t: '支出', m: -350}, {t: '收入', m: 56000},
  {t: '轉出', m: -10000, f: -15}, {t: '轉入', m: 10000},
  {t: '利息', m: -20}, {t: '餘額調整', m: -7}, {t: '折扣', m: 30},
];
const toItems = list => list.flatMap(r => statTypeItems(r, 1));
const assetChange = list => sum(list.map(r => (r.m || 0) + (r.f || 0)));

test('類型彙總：總計＝帳本資產變動（含轉帳手續費）', () => {
  const T = statTypeRows(toItems(raw));
  assert.equal(T.total, assetChange(raw));
  assert.equal(sum(T.rows.map(r => r.v)), T.total);
});

test('類型彙總：轉帳成對時總資產守恆，手續費獨立成一列', () => {
  const T = statTypeRows(toItems(raw));
  const tr = T.rows.find(r => r.t === '轉帳');
  assert.equal(tr.v, 0);          // 轉出 -10,000＋轉入 +10,000
  assert.equal(tr.n, 1);          // 一對只算 1 筆
  assert.equal(T.rows.find(r => r.t === '手續費').v, -15);
  const without = statTypeRows(toItems(raw.filter(r => r.t !== '轉出' && r.t !== '轉入'))).total;
  assert.equal(T.total - without, -15);   // 整筆轉帳只讓總資產少手續費
});

test('類型彙總：外幣轉帳以匯率換算後仍守恆', () => {
  const pair = [{t: '轉出', m: -100, f: -1, xr: 31}, {t: '轉入', m: 100, xr: 31}];
  const T = statTypeRows(pair.flatMap(r => statTypeItems(r, 1)));
  assert.equal(T.total, -31);
});

test('類型彙總：依固定順序排列，未知類型排最後', () => {
  const T = statTypeRows([{t: '其他', v: 1}, {t: '收入', v: 2}, {t: '支出', v: -3}]);
  assert.equal(JSON.stringify(T.rows.map(r => r.t)), JSON.stringify(['支出', '收入', '其他']));
});

test('排行：依金額由大到小，總額與筆數一致', () => {
  const items = [{k: '蝦皮', v: 100}, {k: '無商家', v: 900}, {k: '蝦皮', v: 250}, {k: '家樂福', v: 40}];
  const R = statRankRows(items);
  assert.equal(JSON.stringify(R.rows.map(r => r.k)), JSON.stringify(['無商家', '蝦皮', '家樂福']));
  assert.equal(R.total, 1290);
  assert.equal(R.n, 4);
  assert.equal(R.rows.find(r => r.k === '蝦皮').n, 2);
});

test('比較：合併「其他」後每期合計不變', () => {
  const items = [];
  for (let i = 0; i < 3; i++) for (let k = 0; k < 12; k++) items.push({k: 'c' + k, i, v: (k + 1) * 100 + i});
  const C = statCompareRows(items, 3, 8);
  assert.equal(C.rows.length, 9);
  assert.equal(C.rows.at(-1).k, '其他');
  for (let i = 0; i < 3; i++) assert.equal(C.totals[i], sum(items.filter(x => x.i === i).map(x => x.v)));
});

test('比較：變化率看金額大小（支出 -100→-50 是 -50%），上期為 0 或正負號改變時不計算', () => {
  assert.equal(statChange(150, 100), 0.5);
  assert.equal(statChange(50, 100), -0.5);
  assert.equal(statChange(-50, -100), -0.5);
  assert.equal(statChange(-150, -100), 0.5);
  assert.equal(statChange(10, 0), null);
  assert.equal(statChange(-10, 10), null);
});

test('商家排行：折扣（負支出）併入同商家淨額與筆數', () => {
  const R = statRankRows([{k: '全聯', v: 1200}, {k: '全聯', v: 335}, {k: '全聯', v: -30}]);
  assert.equal(R.rows[0].v, 1505);
  assert.equal(R.rows[0].n, 3);
});
