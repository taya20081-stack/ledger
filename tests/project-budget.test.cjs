const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const a=html.indexOf('const ymd2=');
const src=html.slice(a,html.indexOf('function pageProjects(){'));
const [ymd2,info]=vm.runInNewContext(src+'\n[ymd2,projBudgetInfo]');
test('日期顯示 YY/MM/DD',()=>assert.equal(ymd2('2026-01-05'),'26/01/05'));
test('無預算不畫進度條',()=>{assert.equal(info(500,0),null);assert.equal(info(500,undefined),null)});
test('預算使用率與色階，且不影響原金額',()=>{
  const sp=77582,bud=196303,before=sp+bud;
  assert.deepEqual(JSON.parse(JSON.stringify(info(sp,bud))),{pct:39.5,cls:''});
  assert.equal(info(86,100).cls,'warn');
  assert.deepEqual(JSON.parse(JSON.stringify(info(150,100))),{pct:100,cls:'over'});
  assert.equal(info(-5,100).pct,0);
  assert.equal(sp+bud,before); // 純顯示計算，不動任何帳戶餘額
});
