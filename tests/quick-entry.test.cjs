const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const src=html.slice(html.indexOf('const QUICK_MEAL='),html.indexOf('function quickHistory('));
const [q,story,closest]=vm.runInNewContext(src+'\n[parseQuickEntry,parseQuickStory,quickClosestCategory]');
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
test('從一段敘述拆開多筆，保留商家、日期與不入帳的行程',()=>{
  const r=story('今天去公園玩，花了70買了砲泡水，之後去家樂福吃火鍋花了499',cfg);
  assert.equal(r.rows.length,2);
  assert.equal(r.rows[0].n,'氣泡水');assert.equal(r.rows[0].amt,'70');assert.equal(r.rows[0].s,'飲料');
  assert.equal(r.rows[0].dt,'2026-12-04');assert.equal(r.rows[0].account,'');
  assert.match(r.rows[0].notices[0],/請確認/);
  assert.equal(r.rows[1].n,'火鍋');assert.equal(r.rows[1].amt,'499');assert.equal(r.rows[1].sh,'家樂福');
  assert.equal(r.ignored[0],'今天去公園玩');
});
test('缺少欄位保留草稿，歧義單獨提示，不捏造金額',()=>{
  const r=story('買了咖啡，牛肉麵 180 80，捷運 30、現金',cfg);
  assert.equal(r.rows.length,2);assert.equal(r.rows[0].amt,'');assert.equal(r.rows[0].sh,'');
  assert.equal(r.rows[1].account,'cash');assert.equal(r.rows[1].amt,'30');
  assert.equal(r.issues.length,1);assert.match(r.issues[0].message,/多個可能的金額/);
});

test('口語價金的「的」、付款詞及名稱含數字的商家分開取值',()=>{
  const c={...cfg,accounts:[{id:'fixture',name:'測試銀行信用卡'},{id:'stock',name:'測試證券戶'}]};
  for(const [original,account,shop] of [
    ['今天去公園玩，買了88的水','',''],
    ['今天去公園玩，用測試信用卡買了88的水','fixture',''],
    ['今天去公園玩，用測試信用卡買了88元7-eleven的水','fixture','7-Eleven']
  ]){
    const r=story(original,c).rows[0];
    assert.deepEqual([r.n,r.amt,r.c,r.s,r.account,r.sh,r.dt],['水','88','飲食','飲料',account,shop,'2026-12-04']);
  }
  const ambiguous=story('用測試信用卡買了88元7-11的水',{...c,accounts:[...c.accounts,{id:'two',name:'測試銀行信用卡'}]}).rows[0];
  assert.equal(ambiguous.account,'');
  assert.equal(ambiguous.accountText,'測試信用卡');
  assert.match(ambiguous.notices[0],/沒有唯一相符/);
  assert.equal(ambiguous.sh,'7-Eleven');
  assert.equal(ambiguous.amt,'88');
});

// 以公開產品說明的句型重組測試，不用真實帳目。
// Moneypet: https://moneypet.app/howto/zh-hant/voice-entry
// Wallet Story / Voice Ledger: App Store 上的開發者示範多筆、中文數字、口語付款及收入句型。
const publicFixture={...cfg,accounts:[...cfg.accounts,{id:'ride',name:'悠遊卡'},{id:'testcard',name:'晨光銀行信用卡'}],projects:['XYZ-4321','假日旅行']};
const independentCases=[
  ['晚上吃牛排 360',[['牛排','360','','','','exp']]],
  ['全家買拿鐵 六十五元',[['拿鐵','65','全家','','','exp']]],
  ['昨天在超市花了420元',[['','420','超市','','2026-12-03','exp']]],
  ['午餐雞肉飯 75塊悠遊卡',[['雞肉飯','75','','ride','','exp']]],
  ['咖啡 70 元、午餐 95 元',[['咖啡','70','','','','exp'],['午餐','95','','','','exp']]],
  ['下午8點半吃便當 134',[['便當','134','','','','exp']]],
  ['打工薪水 7000 入帳',[['打工薪水','7000','','','','inc']]],
  ['昨天20點15分，在書店買了一本雜誌，花了我三百二十元。現金',[['一本雜誌','320','書店','cash','2026-12-03','exp']]],
  ['下午8點499元的牛排',[['牛排','499','','','','exp']]],
  ['雞肉飯，75，7-11',[['雞肉飯','75','7-Eleven','','','exp']]],
  ['在7－11買水 20',[['水','20','7-Eleven','','','exp']]],
  ['全家',[['','','全家','','','exp']]],
  ['全家便利商店，水，22',[['水','22','全家','','','exp']]],
  ['飯糰 39 7-eleven',[['飯糰','39','7-Eleven','','','exp']]],
  ['用晨光信用卡在全家買水 20',[['水','20','全家','testcard','','exp']]]
];
for(const [i,[sentence,want]] of independentCases.entries()){
  test('獨立口語例句 '+(i+1),()=>{
    const r=story(sentence,publicFixture);
    assert.equal(r.issues.length,0);
    const rows=Array.from(r.rows,row=>[row.n,row.amt,row.sh,row.account,row.dt,row.kind]);
    assert.deepEqual(rows,want);
  });
}
test('口語日期與時間不各自拆筆；未明寫上下午不猜測',()=>{
  const r=story('我三天前的8點，在網路書店買了一本書，花了我98。晨光信用卡',publicFixture);
  assert.equal(r.rows.length,1);assert.equal(r.issues.length,0);
  const [x]=r.rows;
  assert.deepEqual([x.n,x.amt,x.sh,x.account,x.dt,x.tm],['一本書','98','網路書店','testcard','2026-12-01','']);
  assert.deepEqual(Array.from(x.timeOptions),['08:00','20:00']);
  assert.equal(story('昨天晚上8點，在書店買雜誌80',publicFixture).rows[0].tm,'20:00');
  assert.equal(story('下午8點半吃便當 134',publicFixture).rows[0].tm,'20:30');
});
test('模糊帳戶和商家只列候選，缺資料與非支出不亂填',()=>{
  const x=story('用晨光信用買水20',publicFixture).rows[0];
  assert.equal(x.account,'');assert.equal(x.accountChoices[0].id,'testcard');
  const y=story('在星巴買拿鐵69',publicFixture).rows[0];
  assert.equal(y.sh,'星巴');assert.equal(y.shopChoices[0],'星巴克');
  assert.equal(story('今天沒花錢',publicFixture).rows.length,0);
  assert.equal(story('悠遊卡加值600',publicFixture).rows.length,0);
  assert.match(story('悠遊卡加值600',publicFixture).issues[0].message,/轉帳/);
});
test('車牌只套帳本既有專案，不當成交易品名或金額',()=>{
  const result=story('蔬食便當，83，全家，xyz-4321',publicFixture);
  assert.equal(result.rows.length,1);
  assert.deepEqual([result.rows[0].n,result.rows[0].sh,result.rows[0].amt,result.rows[0].project],['蔬食便當','全家','83','XYZ-4321']);
  const other=story('蔬食便當，83，全家，XYZ-4322',publicFixture).rows[0];
  assert.equal(other.project,'');assert.equal(other.projectChoices[0],'XYZ-4321');
  assert.equal(story('XYZ-4321',publicFixture).rows[0].project,'XYZ-4321');
});

test('逗號後的帳戶與金額附在原品項，不再變成第二筆',()=>{
  const c={...cfg,accounts:[...cfg.accounts,{id:'wallet',name:'錢包'},{id:'digits',name:'測試卡1234'}]};
  for(const [input,amount,account] of [
    ['晚餐吃水餃，錢包80元','80','wallet'],
    ['晚餐吃水餃，錢包８０元','80','wallet'],
    ['晚餐吃水餃 錢包80元','80','wallet'],
    ['晚餐吃水餃\n帳戶：錢包八十元','80','wallet'],
    ['晚餐吃水餃，用錢包付1,280元','1280','wallet'],
    ['晚餐吃水餃，LINE Pay 80元','80','mobile'],
    ['晚餐吃水餃，測試卡1234 80元','80','digits'],
  ]){
    const r=story(input,c);
    assert.equal(r.issues.length,0,input);
    assert.deepEqual(Array.from(r.rows,x=>[x.n,x.amt,x.account,x.c,x.s]),[['水餃',amount,account,'飲食','晚餐']],input);
  }
  const multiple=story('晚餐吃水餃，錢包80元、咖啡65元，現金',c);
  assert.deepEqual(Array.from(multiple.rows,x=>[x.n,x.amt,x.account]),[['水餃','80','wallet'],['咖啡','65','cash']]);
  const conflict=story('晚餐吃水餃80元，錢包90元',c);
  assert.equal(conflict.rows.length,1);
  assert.equal(conflict.rows[0].amt,'80');
  assert.equal(conflict.issues.length,1);
  assert.equal(story('晚餐吃水餃，錢包80元',{...c,accounts:[...c.accounts,{id:'secondWallet',name:'錢包'}]}).rows[0].account,'');
});

test('逗號後的信用卡簡稱與重複尾字仍是同一筆；取消歧義時不猜帳戶',()=>{
  const c={...cfg,accounts:[
    {id:'fixture',name:'虛構銀行信用卡'},
    {id:'fx',name:'虛構外幣帳戶',cur:'JPY'},
    {id:'archived',name:'虛構信用卡',arch:true}
  ]};
  for(const text of ['腳踏車租借，$31，虛構信用卡卡','腳踏車租借，31，虛構信用卡','腳踏車租借 31 虛構信用卡卡','腳踏車租借，31，刷虛構信用卡卡','腳踏車租借，31，帳戶：虛構信用卡卡']){
    const {rows,issues}=story(text,c);
    assert.equal(rows.length,1,text);assert.equal(issues.length,0,text);
    assert.deepEqual([rows[0].n,rows[0].amt,rows[0].account],['腳踏車租借','31','fixture'],text);
  }
  const ambiguous=story('腳踏車租借，31，虛構信用卡卡',{...c,accounts:[...c.accounts,{id:'other',name:'虛構銀行信用卡'}]});
  assert.equal(ambiguous.rows.length,1);
  assert.equal(ambiguous.rows[0].account,'');
  assert.equal(ambiguous.rows[0].accountChoices.length,2);
  const conflict=story('腳踏車租借，31，虛構信用卡卡，虛構外幣帳戶',c);
  assert.equal(conflict.rows.length,1);
  assert.equal(conflict.rows[0].account,'');
  assert.match(conflict.rows[0].notices[0],/多個可能/);
  assert.equal(story('腳踏車租借，31，未知信用卡卡',c).rows[0].account,'');
});

test('緊貼的餐點、金額與帳戶正確辨識，分餐時段只在沒有更明確分類時建議',()=>{
  const opts={...cfg,assumedTime:'19:10',accounts:[{id:'wallet',name:'測試錢包'}]};
  const r=story('拉麵480測試錢包',opts).rows[0];
  assert.deepEqual([r.n,r.amt,r.account,r.c,r.s,r.source],['拉麵','480','wallet','飲食','晚餐','依記帳時間建議']);
  assert.equal(story('午餐拉麵480測試錢包',opts).rows[0].s,'午餐');
  assert.equal(story('12:30 拉麵480測試錢包',opts).rows[0].s,'午餐');
  assert.equal(story('7點 拉麵480測試錢包',opts).rows[0].s,'');
  assert.equal(story('拉麵480測試錢包',{...opts,assumedTime:'15:10'}).rows[0].s,'');
  assert.equal(story('拉麵480測試錢包',{...opts,history:()=>({c:'其他',s:'測試'})}).rows[0].s,'測試');
  assert.equal(story('拉麵480測試錢包',{...opts,history:()=>({conflict:true})}).rows[0].c,'');
});

test('明確餐飲品牌只寫商家及金額，也能建議餐別，不捏造品項',()=>{
  const opts={...cfg,assumedTime:'19:40'};
  const r=story('繼光香香雞160測試卡',opts).rows[0];
  assert.deepEqual([r.n,r.sh,r.amt,r.account,r.c,r.s,r.source],
    ['繼光香香雞','繼光香香雞','160','card','飲食','晚餐','依餐飲商家與記帳時間建議']);
  assert.equal(story('J&G Fried Chicken 160 測試卡',opts).rows[0].sh,'繼光香香雞');
  assert.equal(story('午餐繼光香香雞160測試卡',opts).rows[0].s,'午餐');
  assert.equal(story('繼光香香雞買炸雞160測試卡',opts).rows[0].n,'炸雞');
  assert.equal(story('繼光香香雞買提袋2元測試卡',opts).rows[0].c,'');
  assert.equal(story('全家160測試卡',opts).rows[0].c,'');
  assert.equal(story('繼光香香雞160測試卡',{...opts,assumedTime:'15:10'}).rows[0].s,'');
  assert.equal(story('繼光香香雞160測試卡',{...opts,history:()=>({c:'其他',s:'測試'})}).rows[0].s,'測試');
  assert.equal(story('繼光香香雞160測試卡',{...opts,history:()=>({conflict:true})}).rows[0].c,'');
});

test('預選最接近的既有分類，標示不確定，帳戶不跟著猜',()=>{
  const opts={...cfg,suggestCategory:closest,cats:{exp:[
    {n:'購物',subs:['服飾']},{n:'學習',subs:['文具']},{n:'其他',subs:['其他']}
  ],inc:[{n:'收入',subs:['其它']}]}};
  const keyword=story('桌上文具盒79',opts).rows[0];
  assert.deepEqual([keyword.c,keyword.s,keyword.account],['學習','文具','']);
  assert.match(keyword.source,/建議分類.*確認/);
  const ranked=story('風衣79',{...opts,suggestCategory:a=>closest({...a,rank:()=>[['已刪','舊項'],['購物','服飾']]})}).rows[0];
  assert.deepEqual([ranked.c,ranked.s,ranked.account],['購物','服飾','']);
  const fallback=story('名目未明79',opts).rows[0];
  assert.deepEqual([fallback.c,fallback.s,fallback.account],['其他','其他','']);
  assert.match(fallback.source,/資訊不足/);
  const income=story('收入 名目未明79',opts).rows[0];
  assert.deepEqual([income.c,income.s,income.account],['收入','其它','']);
  assert.equal(story('其他文具盒79現金',opts).rows[0].c,'其他');
  assert.equal(story('名目未明79',{...opts,cats:{exp:[{n:'自訂',subs:['細項']}],inc:[]}}).rows[0].c,'自訂');
  assert.equal(story('名目未明79',{...opts,cats:{exp:[],inc:[]}}).rows[0].c,'');
});
