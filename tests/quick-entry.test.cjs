const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const src=html.slice(html.indexOf('const QUICK_HINTS='),html.indexOf('function quickHistory('));
const q=vm.runInNewContext(src+'\nparseQuickEntry');
const cfg={today:'2026-12-04',accounts:[{id:'card',name:'測試卡'},{id:'cash',name:'現金'},{id:'mobile',name:'Line Pay Money'}],cats:{exp:[{n:'飲食',subs:['午餐','晚餐','飲料']},{n:'交通',subs:['捷運']},{n:'其他',subs:['測試']}],inc:[{n:'收入',subs:['薪資']}]}};
const get=(s,c={})=>JSON.parse(JSON.stringify(q(s,{...cfg,...c})));
test('中文輸入拆出分類、保留實際品項，帳戶留待選擇',()=>{
  const r=get('午餐牛肉麵 １８０');
  assert.equal(r.n,'牛肉麵');assert.equal(r.amt,'180');assert.equal(r.c,'飲食');assert.equal(r.s,'午餐');assert.equal(r.account,'');
  assert.equal(get('牛肉麵180').amt,'180');
  assert.equal(get('水煮蛋*2 20 現金').n,'水煮蛋*2');
});
test('日期、時間、千分位與已存在的帳戶',()=>{
  const r=get('昨天 12:30 午餐 牛肉麵 1,280，測試卡');
  assert.equal(r.dt,'2026-12-03');assert.equal(r.tm,'12:30');assert.equal(r.amt,'1280');assert.equal(r.account,'card');
  assert.equal(get('午餐 牛肉麵 180，LINE Pay').account,'mobile');
  assert.equal(get('午餐 牛肉麵 180 帳戶：不存在').error,'找不到唯一的帳戶，請使用帳本上的名稱，或稍後手動選。');
  assert.equal(get('午餐 牛肉麵 USD 12.50 現金').cu,'USD');
  assert.ok(get('2026/2/29 牛肉麵 180').error);
});
test('明寫分類優先，其次同名歷史；歷史有分歧不猜',()=>{
  const history=()=>({c:'其他',s:'測試'});
  assert.equal(get('午餐牛肉麵 180',{history}).s,'午餐');
  assert.equal(get('牛肉麵 180',{history}).s,'測試');
  assert.equal(get('咖啡 65',{history:()=>({conflict:true})}).c,'');
  assert.equal(get('咖啡 65').s,'飲料');
  assert.equal(get('收入 薪資 32000').kind,'inc');
});
test('拒絕負數、多筆、數字歧義、轉帳及缺品項',()=>{
  for(const s of ['牛肉麵 -180','牛肉麵 0','牛肉麵 180 奶茶 60','轉帳 500 現金','180','牛肉麵 180\n咖啡 65','牛肉麵 180.333'])assert.ok(get(s).error,s);
});