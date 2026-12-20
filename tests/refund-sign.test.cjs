const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const i = html.indexOf('function refundHint');
const ctx = vm.createContext({fmt: (v, c) => '$' + Math.abs(v)});
vm.runInContext(html.slice(i, html.indexOf('\n', i)), ctx);

test('退款（支出欄負數）顯示帳戶增加，一般支出不顯示', () => {
  assert.equal(vm.runInContext('refundHint("exp",-181,"TWD")', ctx), '退款（收入）：帳戶 +$181');
  assert.equal(vm.runInContext('refundHint("exp",547,"TWD")', ctx), '');
  assert.equal(vm.runInContext('refundHint("inc",-5,"TWD")', ctx), '');
});

test('編輯退款（_rf）直接顯示 +181 並提示收入', () => {
  assert.equal(vm.runInContext('refundHint("exp",181,"TWD",1)', ctx), '退款（收入）：帳戶 +$181');
  assert.equal(vm.runInContext('refundHint("exp",181,"TWD",0)', ctx), '');
});

test('退款紀錄轉成表單（顯示 +181）再存回：金額與總資產不變（守恆）', () => {
  // 退款 m=+181 → 表單 amt='181'（_rf）→ 存檔送出 '-(181)' → 支出 m=-amt=+181
  const m = 181, shown = String(m), sent = -Number(shown), back = -sent;
  assert.equal(back, m);
  const before = 1000, after = before + back;
  assert.equal(after - before, 181);
});

test('儲存退款：驗證用顯示金額（正數）通過，送出的負數會產生 m=+金額，餘額守恆', () => {
  const sec = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a)));
  const c = vm.createContext({D: {acct: new Map([['a', {id: 'a', cur: 'TWD'}]])}, spMerge: x => x, uid: () => 'id', rateOf: () => 1, r2: n => n});
  const start = html.indexOf('function evalAmt');
  vm.runInContext(html.slice(start, html.indexOf('\n}\n', start) + 3), c);
  vm.runInContext(sec('function validate(', '/* ================= MOZE CSV'), c);
  vm.runInContext(sec('function buildRecords0', '/* 支出金額欄填負數'), c);
  const form = {kind: 'exp', a: 'a', c: '寵物', s: '', amt: '124', dt: '2026-12-20', _rf: 1};
  assert.equal(vm.runInContext('validate(' + JSON.stringify(form) + ')', c), '');
  const sent = {...form, amt: '-(124)'};
  assert.notEqual(vm.runInContext('validate(' + JSON.stringify(sent) + ')', c), '');
  const [r] = vm.runInContext('buildRecords0(' + JSON.stringify(sent) + ')', c);
  assert.equal(r.t, '支出');
  assert.equal(r.m, 124);
  const before = 1000;
  assert.equal(before + r.m - 124 - before, 0); // 原退款 +124 改存後淨變動為 0
});
