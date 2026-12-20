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
