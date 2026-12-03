const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const a = html.indexOf('const latin1=b=>'), b = html.indexOf('function decodeFromCanvas');
assert.ok(a >= 0 && b > a);
const {parseInvoice, isLeftQR, isRightQR} = new Function('r2', html.slice(a, b) + ';return{parseInvoice,isLeftQR,isRightQR}')(x => Math.round(x * 100) / 100);

const head = 'AB12345678' + '1121203' + '1234' + '00000064' + '00000064' + '00000000' + '12345678' + 'A'.repeat(24);
const mk = (l, r, inQR, cnt, enc = '1') => [
  Buffer.from(`${head}:**********:${inQR}:${cnt}:${enc}:${l}`, 'utf8'),
  r == null ? null : Buffer.from('**' + r, 'utf8')];

test('左右 QR 合併：不論結尾有無冒號，品項都完整', () => {
  for (const [l, r] of [['牛奶:2:25:麵包:1:30', '雞蛋:1:60'], ['牛奶:2:25:麵包:1:30:', '雞蛋:1:60:']]) {
    const [L, R] = mk(l, r, 2, 3);
    assert.ok(isLeftQR(L) && isRightQR(R));
    const inv = parseInvoice(L, R);
    assert.deepEqual(inv.items.map(i => i.n), ['牛奶', '麵包', '雞蛋']);
    assert.equal(inv.items.reduce((s, i) => s + i.amt, 0), 140);
    assert.equal(inv.needRight, false);
    assert.equal(inv.dt, '2023-12-03');
  }
});

test('只讀到左 QR：回報還需要右 QR', () => {
  const [L] = mk('牛奶:2:25:麵包:1:30:', null, 2, 3);
  const inv = parseInvoice(L, null);
  assert.equal(inv.items.length, 2);
  assert.equal(inv.needRight, true);
});

test('Big5 編碼品名', () => {
  const [L] = mk('', null, 1, 1, '0');
  const big5 = Buffer.concat([L.subarray(0, L.length), Buffer.from([0xB5, 0xB9])]); // 「牛」尚未組成完整品項，僅驗證不丟例外
  assert.doesNotThrow(() => parseInvoice(big5, null));
});

// ---- 截圖辨識（掃明細）解析：電子發票 App 明細畫面的幾種排版 ----
const ra = html.indexOf('const RC_SKIP='), rb = html.indexOf('function openReceiptText');
assert.ok(ra >= 0 && rb > ra);
const parseReceiptText = new Function('r2', 'D', 'TODAY', html.slice(ra, rb) + ';return parseReceiptText')(x => Math.round(x * 100) / 100, {live: []}, () => '2026-12-03');
const sumOf = t => parseReceiptText(t).items.reduce((s, i) => s + i.amt, 0);

test('截圖明細：品名與金額同行、分行、數量×單價、$ 與負號折扣', () => {
  assert.equal(sumOf('鮮乳 1 65\n茶葉蛋 2 40\n折扣 -5\n總計 100'), 100);
  assert.equal(sumOf('鮮乳\n65\n茶葉蛋\n40\n折扣\n-5\n總計\n100'), 100);
  assert.equal(sumOf('鮮乳\n1 x 65 65\n茶葉蛋\n2 x 20 40\n折扣 -5'), 100);
  const r = parseReceiptText('統一鮮乳 936ml\n$65\n商品折扣\n-$5\n茶葉蛋\n$20');
  assert.deepEqual(r.items.map(i => [i.n, i.amt]), [['統一鮮乳 936ml', 65], ['商品折扣', -5], ['茶葉蛋', 20]]);
});
