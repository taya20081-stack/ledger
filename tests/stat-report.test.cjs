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
vm.runInContext(html.slice(start, stop) + ';this.api={statTypeRows,statRankRows,statCompareRows,statChange}', ctx);
const {statTypeRows, statRankRows, statCompareRows, statChange} = ctx.api;
const sum = list => list.reduce((a, x) => a + x, 0);

// 測試用假資料：兩個帳戶、支出／收入／轉帳（含手續費）／餘額調整
const records = [
  {t: '支出', v: -1200}, {t: '支出', v: -350}, {t: '收入', v: 56000},
  {t: '轉出', v: -10000}, {t: '轉入', v: 10000}, {t: '手續費', v: -15},
  {t: '利息', v: -20}, {t: '餘額調整', v: -7}, {t: '折扣', v: 30},
];

test('類型彙總：總計＝所有記錄加總，各列筆數加起來＝總筆數', () => {
  const T = statTypeRows(records);
  assert.equal(T.total, sum(records.map(r => r.v)));
  assert.equal(T.n, records.length);
  assert.equal(sum(T.rows.map(r => r.v)), T.total);
});

test('類型彙總：轉帳成對時總資產守恆（轉出＋轉入＝0）', () => {
  const before = statTypeRows(records.filter(r => r.t !== '轉出' && r.t !== '轉入')).total;
  const after = statTypeRows(records).total;
  assert.equal(after, before);
  const tr = statTypeRows(records).rows.filter(r => r.t === '轉出' || r.t === '轉入');
  assert.equal(sum(tr.map(r => r.v)), 0);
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

test('比較：變化率，上期為 0 時不計算', () => {
  assert.equal(statChange(150, 100), 0.5);
  assert.equal(statChange(50, 100), -0.5);
  assert.equal(statChange(10, 0), null);
});
