#!/usr/bin/env node
'use strict';
/* 金額正規化遷移（v4.0.23）：讀取 App「匯出備份」的 JSON，找出金額小數位數超過幣別規定的記錄。
   規則與 App 寫入時的 normAmounts() 相同：台幣、日圓、韓元整數，其他幣別最多 2 位，正負對稱四捨五入。
   預設只做 dry-run（不寫任何檔案）；加 --apply 才輸出「只含需修正記錄」的合併匯入檔。
   重複執行安全：已正規化的記錄不會再列入，修正檔匯入後再跑一次應為 0 筆。
   用法：
     node scripts/migrate-amounts.cjs 記帳備份.json            # dry-run，只列統計
     node scripts/migrate-amounts.cjs 記帳備份.json --apply    # 產生 記帳備份.amounts-fix.json
   之後在 App「備份與還原」用「合併匯入」選修正檔（依 u 較新者覆蓋，不會刪任何資料）。 */
const fs = require('node:fs');
const DEC = {TWD: 0, JPY: 0, KRW: 0};
const FIELDS = ['m', 'f', 'd'];
function normAmt(v, places) {
  const k = 10 ** places, a = Math.round((Math.abs(v) + Number.EPSILON) * k) / k;
  return a === 0 ? 0 : v < 0 ? -a : a;
}
function plan(backup, now = Date.now()) {
  if (!backup || !Array.isArray(backup.recs) || !Array.isArray(backup.accts)) throw new Error('不是本 App 的備份檔');
  const cur = new Map(backup.accts.map(a => [a.id, a.cur || 'TWD']));
  const fixes = [], invalid = [];
  for (const r of backup.recs) {
    if (!r || r.x) continue;
    const places = DEC[r.cu || cur.get(r.a) || 'TWD'] ?? 2;
    const next = {...r}; let changed = false;
    for (const k of FIELDS) {
      if (r[k] === undefined || r[k] === null || r[k] === '') continue;
      const v = Number(r[k]);
      if (!Number.isFinite(v)) { invalid.push({id: r.id, dt: r.dt, field: k}); continue; }
      const n = normAmt(v, places);
      if (n !== r[k]) { next[k] = n; changed = true; }
    }
    if (changed) fixes.push({before: r, after: {...next, u: Math.max(now, (r.u || 0) + 1)}});
  }
  return {fixes, invalid, total: backup.recs.length};
}
function main(argv) {
  const file = argv.find(a => !a.startsWith('--'));
  if (!file) { console.error('用法：node scripts/migrate-amounts.cjs <備份.json> [--apply]'); return 2; }
  const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
  const {fixes, invalid, total} = plan(backup);
  const diff = fixes.reduce((s, x) => s + FIELDS.reduce((t, k) => t + ((x.after[k] ?? 0) - (x.before[k] ?? 0)), 0), 0);
  console.log(`共 ${total} 筆記錄；需修正 ${fixes.length} 筆；無效金額 ${invalid.length} 筆；修正後金額淨變動 ${Math.round(diff * 100) / 100}`);
  for (const x of fixes.slice(0, 20)) console.log(`  ${x.before.dt} ${x.before.id}: ` + FIELDS.filter(k => x.before[k] !== x.after[k]).map(k => `${k} ${x.before[k]} → ${x.after[k]}`).join('，'));
  for (const x of invalid.slice(0, 20)) console.log(`  無效 ${x.dt} ${x.id}.${x.field}（不自動修改，請在 App 手動確認）`);
  if (!argv.includes('--apply')) { console.log('dry-run：未寫入任何檔案。確認後加 --apply。'); return 0; }
  if (!fixes.length) { console.log('沒有需要修正的記錄，未產生檔案。'); return 0; }
  const out = file.replace(/\.json$/i, '') + '.amounts-fix.json';
  fs.writeFileSync(out, JSON.stringify({accts: backup.accts, recs: fixes.map(x => x.after)}));
  console.log('已產生 ' + out + '，請用 App 的「合併匯入」匯入。');
  return 0;
}
if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = {plan, normAmt};
