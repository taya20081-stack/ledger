const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const html = readFileSync(__dirname + '/../index.html', 'utf8');
const a = html.indexOf('function acctNwSeries'), b = html.indexOf('/* 帳戶頁組合圖');
const ovA = html.indexOf('function ovParse'), ovB = html.indexOf('function inboxSharedStatus()');
assert.ok(a >= 0 && b > a && ovA > 0 && ovB > ovA);
const ctx = {};
vm.runInNewContext(html.slice(a, b) + html.slice(ovA, ovB) +
  ';this.series=acctNwSeries;this.items=debtItems;this.at=debtAt;this.ov=ovParse', ctx);

const rate = c => c === 'USD' ? 30 : 1, val = r => r.m + (r.f || 0);
const addM = (d, n) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() + n); return t.toISOString().slice(0, 10); };
const occ = (ru, k) => addM(ru.start, k);
const amtOf = (ru, k) => (ru.ov && ru.ov[k + 1 + (ru.off || 0)]) || +ru.fs.amt;
const ACCTS = [{id: 'bank', init: 1000000, cur: 'TWD'}, {id: 'old', init: 5, cur: 'TWD', arch: 1}];
// 信貸：共 84 期，第 27 期＝2026-12-05（off=26），第 28～83 期 30,350，第 84 期 29,886
const loan = {id: 'L', name: '信貸', fq: 'M', on: 1, cnt: 84, off: 26, start: '2026-12-05', fs: {kind: 'exp', a: 'bank', amt: '30350'}, ov: {84: 29886}};
const TD = '2026-12-08';

// 以「已產生記錄」模擬 App：只有日期 <= 今天 的各期已預排（RULE_AHEAD 62 天）
function world(td, extra = []) {
  const recs = new Map();
  for (let k = 0; k + 26 < 84; k++) { const d = occ(loan, k); if (d <= addM(td, 2)) recs.set('L_' + k + '_0', {id: 'L_' + k + '_0', a: 'bank', dt: d, m: -amtOf(loan, k)}); }
  for (const r of extra) recs.set(r.id, r);
  return recs;
}
const items = (recs, rules = [loan], groups = () => []) =>
  Array.from(ctx.items(rules, ACCTS, rate, groups, id => recs.get(id), val, occ, amtOf));
const nw = (recs, items_, td = TD) => {
  const live = [...recs.values()].sort((x, y) => y.dt < x.dt ? -1 : 1);
  return Array.from(ctx.series([{to: td}], td, ACCTS, live, rate, () => 'TWD', val, items_))[0];
};

test('信貸未到期還款總額＝第 28～83 期 56×30,350＋第 84 期 29,886（第 27 期 12/5 已入帳）', () => {
  assert.equal(ctx.at(items(world(TD)), TD), 56 * 30350 + 29886);
  assert.equal(56 * 30350 + 29886, 1729486);
});

test('資產守恆：還款一期後資產減少、負債同額減少、淨資產不變', () => {
  const day = (d, items_ = items(world(d))) => ({
    asset: nw(world(d), [], d), debt: ctx.at(items_, d), net: nw(world(d), items_, d)});
  const before = day('2027-01-04'), after = day('2027-01-05');   // 1/5 為第 28 期
  assert.equal(before.asset - after.asset, 30350, '資產減少一期');
  assert.equal(before.debt - after.debt, 30350, '負債同額減少');
  assert.equal(before.net, after.net, '淨資產不變');
});

test('資產守恆：每一期還款後淨資產都不變；最後一期（第 84 期）用 ov 金額、還清後負債為 0', () => {
  const day = d => nw(world(d), items(world(d)), d);
  const first = day('2027-01-04');
  for (let k = 28; k <= 84; k++) {   // 第 k 期當日，與前一天比較
    const d = occ(loan, k - 27), prev = new Date(d + 'T00:00:00Z'); prev.setUTCDate(prev.getUTCDate() - 1);
    assert.equal(day(d), day(prev.toISOString().slice(0, 10)), '第 ' + k + ' 期');
  }
  assert.equal(day('2031-09-05'), first);
  assert.equal(ctx.at(items(world('2031-08-05')), '2031-08-05'), 29886);
  assert.equal(ctx.at(items(world('2031-09-05')), '2031-09-05'), 0);
});

test('歷史回算：各月底負債＝當時尚未繳的期數總額（接手中途期數，歷史全部計入）', () => {
  const it = items(world(TD));
  assert.equal(ctx.at(it, '2026-11-30'), 1729486 + 30350);
  assert.equal(ctx.at(it, '2026-12-31'), 1729486);
  assert.equal(ctx.at(it, '2027-06-30'), 1729486 - 6 * 30350);
});

test('從第 1 期開始的規則：起始日之前不計負債', () => {
  const r = {...loan, id: 'N', off: 0, start: '2027-01-05', cnt: 3, ov: null};
  const it = items(new Map(), [r]);
  assert.equal(ctx.at(it, '2026-12-31'), 0);
  assert.equal(ctx.at(it, '2027-01-05'), 2 * 30350);
});

test('分期付款：未到期各期（含利息）算負債，繳一期淨資產不變', () => {
  const inst = {id: 'G', fq: 'I', start: '2026-11-01', off: 0};
  const recs = new Map([['p1', {id: 'p1', a: 'bank', dt: '2026-11-01', m: -1000}], ['p2', {id: 'p2', a: 'bank', dt: '2026-12-01', m: -1000}],
    ['p3', {id: 'p3', a: 'bank', dt: '2027-01-01', m: -1000}], ['i3', {id: 'i3', a: 'bank', dt: '2027-01-01', m: -50, t: '利息'}], ['x', {id: 'x', a: 'bank', dt: '2027-02-01', m: -1000, x: 1}]]);
  const groups = () => [...recs.values()];
  const it = items(recs, [inst], groups);
  assert.equal(ctx.at(it, TD), 1050);
  const n1 = nw(recs, it, TD);
  const n2 = nw(recs, it, '2027-01-01');
  assert.equal(n1, n2);
});

test('封存帳戶與匯率：外幣帳戶負債換算 TWD，封存帳戶不計', () => {
  const accts = [{id: 'u', init: 0, cur: 'USD'}, {id: 'o', init: 0, cur: 'TWD', arch: 1}];
  const r = {...loan, id: 'U', fs: {kind: 'exp', a: 'u', amt: '10'}, cnt: 2, off: 0, ov: null};
  const r2 = {...r, id: 'V', fs: {kind: 'exp', a: 'o', amt: '10'}};
  const it = Array.from(ctx.items([r, r2], accts, rate, () => [], () => null, val, occ, amtOf));
  assert.equal(ctx.at(it, '2026-12-05'), 10 * 30);
});

test('ovParse：只接受 {期數:正數}', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.ov('{"84":29886}'))), {84: 29886});
  for (const bad of ['[1]', '{"0":5}', '{"3":-1}', '{"a":1}', 'x', null]) assert.equal(ctx.ov(bad), null);
});

test('一致性：各規則剩餘金額加總＝頂端未繳總額＝淨資產扣的負債（含 ov 末期）', () => {
  const inst = {id: 'G', fq: 'I', start: '2026-11-01', off: 0};
  const recs = world(TD);
  recs.set('p3', {id: 'p3', a: 'bank', dt: '2027-01-01', m: -1000});
  recs.set('p4', {id: 'p4', a: 'bank', dt: '2026-11-01', m: -1000});
  const it = items(recs, [loan, inst], id => id === 'G' ? [recs.get('p3'), recs.get('p4')] : []);
  const total = ctx.at(it, TD);
  assert.equal(ctx.at(it, TD, 'L'), 1729486);
  assert.equal(ctx.at(it, TD, 'G'), 1000);
  assert.equal(ctx.at(it, TD, 'L') + ctx.at(it, TD, 'G'), total);
  assert.equal(nw(recs, []) - nw(recs, it), total);   // 淨資產差額＝頂端總額
});

test('週期進度條：已繳／剩期數與剩餘金額和淨資產負債同口徑（信貸 27/84、含 ov）', () => {
  const e = html.indexOf('function ruleProg'), f = html.indexOf('function pageRules(){', e);
  assert.ok(e > 0 && f > e);
  const c2 = {money: n => '$' + n.toLocaleString('en-US'), rulePosted: () => 1};   // 已入帳 1 次（off=26 → 已繳 27）
  vm.runInNewContext(html.slice(a, b) + html.slice(e, f) + ';this.prog=ruleProg;this.at=debtAt', c2);
  const it = items(world(TD));
  const out = c2.prog(loan, '支出', TD, it);
  assert.match(out, /已繳 27 \/ 84 期/);
  assert.match(out, /剩餘 \$1,729,486/);
  assert.match(out, /width:32%/);   // 27/84
  assert.equal(c2.at(it, TD, 'L'), 1729486);
  const done = c2.prog({...loan, off: 83}, '支出', TD, []);   // 已繳 84/84
  assert.match(done, /已繳清/);
  assert.doesNotMatch(done, /剩餘/);
});

test('updrule 只帶 cnt／ov 也要走「改規則」流程（否則被當成只改假日的指令而略過）', () => {
  const e = html.indexOf('function updruleEdits'), f = html.indexOf('function ovParse');
  assert.ok(e > 0 && f > e);
  const c3 = {};
  vm.runInNewContext(html.slice(e, f) + ';this.edits=updruleEdits', c3);
  assert.equal(c3.edits({kind: 'updrule', n: '信貸', ov: '{"84":29886}'}), true);
  assert.equal(c3.edits({kind: 'updrule', n: '信貸', cnt: 84}), true);
  assert.equal(c3.edits({kind: 'updrule', n: '信貸', amt: 100}), true);
  assert.equal(c3.edits({kind: 'updrule', n: '信貸', wk: 'prev'}), false);
  assert.equal(c3.edits({kind: 'updrule', n: '信貸', ov: ''}), false);
});

test('各期明細：已繳／未繳依日期、金額含 ov，未繳加總＝負債 1,729,486', () => {
  const e = html.indexOf('function ruleSchedule'), f = html.indexOf('function ruleSchedHTML');
  assert.ok(e > 0 && f > e);
  const c4 = {};
  vm.runInNewContext(html.slice(e, f) + ';this.sched=ruleSchedule', c4);
  const recs = world(TD);
  const rows = Array.from(c4.sched(loan, TD, id => recs.get(id), amtOf, occ, val)).map(r => ({...r}));
  assert.equal(rows.length, 1 + 58);   // 接手前 1～26 期合成一列＋第 27～84 期
  assert.deepEqual(rows[0], {no: '1～26', dt: '', amt: 0, paid: true});
  assert.deepEqual(rows[1], {no: 27, dt: '2026-12-05', amt: 30350, paid: true});
  assert.deepEqual(rows[2], {no: 28, dt: '2027-01-05', amt: 30350, paid: false});
  assert.deepEqual(rows.at(-1), {no: 84, dt: '2031-09-05', amt: 29886, paid: false});
  assert.equal(rows.filter(r => !r.paid).reduce((s, r) => s + r.amt, 0), ctx.at(items(recs), TD));
  assert.equal(rows.filter(r => !r.paid).length, 57);
});

test('只算信貸類：國泰人壽保費（有總次數但名稱不含「貸」）不計入負債，進度條標示不計入淨資產', () => {
  const ins = {id: 'I1', name: '國泰人壽', fq: 'Y', on: 1, cnt: 14, off: 4, start: '2026-12-05', fs: {kind: 'exp', a: 'bank', amt: '48000'}};
  const recs = world(TD);
  const only = items(recs, [loan]), both = items(recs, [loan, ins]);
  assert.equal(ctx.at(both, TD), ctx.at(only, TD));
  assert.equal(ctx.at(both, TD, 'I1'), 0);
  assert.equal(ctx.at(both, TD), 1729486);
  assert.equal(nw(recs, both), nw(recs, only));   // 淨資產不受保費影響
  const forced = items(recs, [loan, {...ins, debt: true}]);   // 明確指定 debt:true 才算
  assert.ok(ctx.at(forced, TD, 'I1') > 0);
  const off = items(recs, [{...loan, debt: false}]);
  assert.equal(ctx.at(off, TD), 0);
  const e = html.indexOf('function ruleProg'), f = html.indexOf('function pageRules(){', e);
  const c5 = {money: n => '$' + n.toLocaleString('en-US'), rulePosted: () => 1};
  vm.runInNewContext(html.slice(a, b) + html.slice(e, f) + ';this.prog=ruleProg', c5);
  assert.match(c5.prog({...ins, off: 4}, '支出', TD, both), /不計入淨資產/);
  assert.doesNotMatch(c5.prog(loan, '支出', TD, both), /不計入/);
});
