// 設計規格檢查：字級 6 級、圓角 4 級、CSS 不得出現寫死的色碼。
// 新增樣式時請用 :root 的 token（--fs-*、--r-*、--white 等），不要直接寫數字或色碼。
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const style = html.match(/<style>([\s\S]*?)<\/style>/)[1];
// 去掉 token 定義（--xxx:值;）後再檢查，token 本身可以寫數值與色碼。
const body = html.replace(/--[\w-]+:\s*[^;}]+/g, '');

test('字級只能用 --fs-* token（唯一例外：56px 的歡迎頁大圖示）', () => {
  const bad = [...body.matchAll(/font-size:\s*([\d.]+)px/g)].filter(m => m[1] !== '56').map(m => m[0]);
  const bad2 = [...body.matchAll(/font:\s*(?:[\w-]+\s+){0,2}([\d.]+)px/g)].map(m => m[0]);
  assert.deepStrictEqual([...bad, ...bad2], []);
});

test('圓角只能用 --r-* token、0 或 50%', () => {
  const bad = [...body.matchAll(/border-radius:\s*([^;}"]+)/g)]
    .map(m => m[1].trim()).filter(v => /\d+px/.test(v));
  assert.deepStrictEqual(bad, []);
});

test('CSS 不得直接寫色碼（theme-color meta 與 JS 內的分類資料除外）', () => {
  const css = style.replace(/--[\w-]+:\s*[^;}]+/g, '');
  const bad = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0]);
  assert.deepStrictEqual(bad, []);
});

test('字級 token 只有 6 級、圓角 token 只有 4 級', () => {
  assert.strictEqual(new Set([...style.matchAll(/--fs-(\w+):/g)].map(m => m[1])).size, 6);
  assert.strictEqual(new Set([...style.matchAll(/--r-(\w+):/g)].map(m => m[1])).size, 4);
});
