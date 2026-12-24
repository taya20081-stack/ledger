'use strict';
// 在背景 Chrome 執行 App 本身邏輯的直寫：總資產守恆、單次提交、備份、重跑不重複。需要 Chrome。
const test=require('node:test');
const assert=require('node:assert/strict');
const {appWrite}=require('../connector/claude-app-write.cjs');

const prefix='projects/money-app-54e0d/databases/(default)/documents/users/owner/';
const NOW=Date.parse('2026-12-24T04:00:00Z');
const ref=n=>'claude_'+String(n).padStart(36,'0');
const rec=(id,extra)=>({id,a:'cash',t:'支出',c:'飲食',s:'午餐',m:-100,f:0,d:0,n:'便當',sh:'老店',dt:'2024-03-01',tm:'12:00',p:'舊專案',ds:'',tg:'',w:'',k:'',g:'',o:1,u:1,...extra});
const accts=[{id:'cash',name:'現金',cur:'TWD',init:10000,grp:'現金'},{id:'bank',name:'銀行',cur:'TWD',init:50000,grp:'銀行'}];

function firestore({beforeCommit,denied}={}){
  let version=1;const docs=new Map(),commits=[];
  const put=(path,fields)=>docs.set(path,{name:prefix+path,fields,updateTime:String(version++)});
  const kv=(k,v)=>put('kv/'+k,{j:{stringValue:JSON.stringify(v)},u:{integerValue:'1'}});
  const month=(m,rows)=>put('mon/'+m,{r:{mapValue:{fields:Object.fromEntries(rows.map(r=>[r.id,{stringValue:JSON.stringify(r)}]))}}});
  kv('accts',accts);
  kv('cats',{exp:[{n:'飲食',subs:['午餐']}],inc:[{n:'收入',subs:['薪水']}],u:1});
  kv('rules',[]);kv('tpls',[]);kv('settings',{excl:[],u:1});
  const json=(status,body)=>({ok:status===200,status,json:async()=>body});
  async function request(url,options){
    const body=JSON.parse(options.body);
    if(url.endsWith(':batchGet'))return json(200,body.documents.map(name=>{const d=docs.get(name.slice(prefix.length));return d?{found:structuredClone(d)}:{missing:name}}));
    if(denied)return json(403,{error:{status:'PERMISSION_DENIED'}});
    beforeCommit?.(api);
    for(const w of body.writes){
      const name=w.verify??w.update.name,d=docs.get(name.slice(prefix.length)),c=w.currentDocument;
      if(c.exists===false?d:d?.updateTime!==c.updateTime)return json(400,{error:{status:'FAILED_PRECONDITION'}});
    }
    for(const w of body.writes){
      if(!w.update)continue;
      const path=w.update.name.slice(prefix.length),old=docs.get(path);
      if(w.updateMask){
        const fields={...old?.fields?.r?.mapValue?.fields,...w.update.fields.r.mapValue.fields};
        put(path,{r:{mapValue:{fields}}});
      }else put(path,w.update.fields);
    }
    commits.push(body.writes);
    return json(200,{});
  }
  const api={docs,commits,put,kv,month,request,
    rows(){return [...docs].filter(([p])=>p.startsWith('mon/')).flatMap(([,d])=>Object.values(d.fields.r.mapValue.fields).map(v=>JSON.parse(v.stringValue)))},
    value(k){return JSON.parse(docs.get('kv/'+k).fields.j.stringValue)},
    // 總資產＝期初＋所有未刪除明細；until 之後的預排紀錄不算
    total(until='9999'){return accts.reduce((s,a)=>s+a.init,0)+this.rows().filter(r=>!r.x&&r.dt<=until).reduce((s,r)=>s+r.m+r.f+(r.d||0),0)},
  };
  return api;
}
const backups=[];
const write=(fs,n,command,extra)=>appWrite({operation:'app',reference:ref(n),command},
  {owner:'owner',idToken:'t',fetch:fs.request,now:NOW,backup:async b=>{backups.push(b)},...extra});
function seeded(options){
  const fs=firestore(options);
  fs.month('2024-03',[rec('a'),rec('b',{m:-250,n:'咖啡'})]);
  fs.month('2024-04',[rec('out',{t:'轉出',c:'轉帳',s:'轉帳',m:-500,k:'t1',n:'',sh:'',p:'',dt:'2024-04-01'}),rec('in',{a:'bank',t:'轉入',c:'轉帳',s:'轉帳',m:500,k:'t1',n:'',sh:'',p:'',dt:'2024-04-01'})]);
  return fs;
}

test('改名、搬移專案、清商家名稱：舊月份直接改，總資產不變',{timeout:120000},async()=>{
  const fs=seeded(),total=fs.total();
  const steps=[{kind:'rename_all',n:'便當',nn:'午餐盒'},{kind:'rensub',k:'exp',c:'飲食',s:'午餐',ns:'正餐'},
    {kind:'renproj',o:'舊專案',nv:'新專案'},{kind:'rename_shop',n:'老店',nn:'新店'},{kind:'mvproj',o:'新專案',nv:'搬過去',d1:'2024-03-01',d2:'2024-03-31'},{kind:'clrshop',n:'新店'}];
  for(const [i,command] of steps.entries()){
    const result=await write(fs,10+i,command);
    assert.equal(result.status,'applied',command.kind+' '+JSON.stringify(result));
    assert.equal(fs.total(),total,command.kind);
  }
  const a=fs.rows().find(r=>r.id==='a');
  assert.deepEqual([a.n,a.s,a.p,a.sh,a.m,a.ae],['午餐盒','正餐','搬過去','',-100,'claude']);
  assert.deepEqual(fs.value('cats').exp.find(c=>c.n==='飲食').subs,['正餐']);
  assert.equal(JSON.parse(backups.find(b=>b.command.kind==='rename_all').records[0].before).n,'便當');
});

test('餘額調整：只改目標帳戶，總資產剛好增減差額，重跑不重複',{timeout:60000},async()=>{
  const fs=seeded(),total=fs.total();
  const command={kind:'bal',a:'cash',amt:8000,dt:'2026-12-24',tm:'12:00'};
  const first=await write(fs,20,command);
  assert.equal(first.status,'applied',JSON.stringify(first));
  const adjust=fs.rows().find(r=>r.t==='餘額調整');
  assert.equal(10000-100-250-500+adjust.m,8000);
  assert.equal(fs.total(),total+adjust.m);
  const again=await write(fs,20,command);
  assert.equal(again.status,'applied');
  assert.equal(fs.commits.length,1);
  assert.equal((await write(fs,20,{...command,amt:1})).status,'conflict');
});

test('週期：新增、改金額、刪除都不動已入帳紀錄與今天以前的總資產',{timeout:90000},async()=>{
  const fs=seeded();
  const created=await write(fs,30,{kind:'exp',amt:100,a:'cash',c:'飲食',s:'午餐',n:'房租',dt:'2026-11-01',tm:'12:00',rep:'M'});
  assert.equal(created.status,'applied',JSON.stringify(created));
  assert.equal(fs.value('rules').length,1);
  const booked=fs.total('2026-12-24');
  const past=fs.rows().filter(r=>r.n==='房租'&&r.dt<='2026-12-24').map(r=>r.m);
  assert.deepEqual(past,[-100,-100]);
  const updated=await write(fs,31,{kind:'updrule',n:'房租',amt:300});
  assert.equal(updated.status,'applied',JSON.stringify(updated));
  assert.equal(fs.value('rules')[0].fs.amt,'300');
  assert.equal(fs.total('2026-12-24'),booked);
  const removed=await write(fs,32,{kind:'delrule',n:'房租'});
  assert.equal(removed.status,'applied',JSON.stringify(removed));
  assert.equal(fs.value('rules').length,0);
  assert.equal(fs.total('2026-12-24'),booked);
});

test('持股與黃金：只改設定，不動任何記錄',{timeout:60000},async()=>{
  const fs=seeded(),rows=JSON.stringify(fs.rows());
  assert.equal((await write(fs,40,{kind:'hold',n:'0050',sh:'100'})).status,'applied');
  assert.equal((await write(fs,41,{kind:'gold',q:'3',u:'錢'})).status,'applied');
  assert.equal(fs.value('settings').gold.q,3);
  assert.equal(fs.value('settings').hold[0].code,'0050');
  assert.equal(fs.value('settings').theme,undefined);
  assert.equal(JSON.stringify(fs.rows()),rows);
});

test('範圍外舊紀錄：改金額只差該筆差額，刪除一併留下墓碑',{timeout:60000},async()=>{
  const fs=seeded(),total=fs.total();
  const edited=await write(fs,50,{kind:'edit',dt:'2024-03-01',n:'便當',amt:'150'});
  assert.equal(edited.status,'applied',JSON.stringify(edited));
  assert.equal(fs.total(),total-50);
  const gone=await write(fs,51,{kind:'del',dt:'2024-03-01',n:'咖啡'});
  assert.equal(gone.status,'applied',JSON.stringify(gone));
  assert.equal(fs.total(),total-50+250);
});

test('期間帳本被改過就重算；權限不足、找不到目標、不支援的指令都不寫入',{timeout:90000},async()=>{
  let touched=false;
  const fs=seeded({beforeCommit(api){if(!touched){touched=true;api.month('2024-05',[rec('z',{dt:'2024-05-01',m:-1000,n:'插隊'})]);api.month('2024-03',[rec('a',{m:-999}),rec('b',{m:-250,n:'咖啡'})])}}});
  const result=await write(fs,60,{kind:'bal',a:'cash',amt:5000,dt:'2026-12-24',tm:'12:00'});
  assert.equal(result.status,'applied',JSON.stringify(result));
  assert.equal(10000-999-250-500-1000+fs.rows().find(r=>r.t==='餘額調整').m,5000);
  const denied=seeded({denied:true});
  assert.equal((await write(denied,61,{kind:'gold',q:'1',u:'錢'})).status,'permission_denied');
  const other=seeded();
  assert.equal((await write(other,62,{kind:'edit',dt:'2024-03-01',n:'沒有這筆',amt:'1'})).status,'rejected');
  assert.equal((await write(other,63,{kind:'px'})).status,'invalid_request');
  assert.equal(denied.commits.length+other.commits.length,0);
});
