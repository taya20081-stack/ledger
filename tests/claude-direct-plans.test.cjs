'use strict';
// 轉帳、分期、投資、海外手續費的直寫：交易前後總資產守恆。
const test=require('node:test');
const assert=require('node:assert/strict');
const {execute}=require('../connector/v4-direct-core.cjs');
const {fixture}=require('./inbox-fixture.cjs');

const init={cash:100000,bank:50000,card:0,usd:0};
const accounts=new Map(Object.entries({cash:['TWD','現金'],bank:['TWD','銀行'],card:['TWD','信用卡'],usd:['USD','外幣']})
  .map(([id,[cur,grp]])=>[id,{id,cur,grp,name:id,arch:false}]));
const cats={exp:[{n:'飲食',subs:['午餐']},{n:'投資',subs:['股票']},{n:'個人支出',subs:['手續費','分期']}],inc:[{n:'收入',subs:['股票出售']}]};
const ref=n=>'claude_'+String(n).padStart(36,'0');
const NOW=Date.parse('2026-12-24T12:00:00+08:00');

function fakeStore(shops=['淘寶']){
  const months=new Map(),receipts=new Map(),inbox=new Map();
  const get=m=>structuredClone(months.get(m)||{});
  return {months,inbox,isTransient:()=>false,readMonth:async(o,m)=>get(m),
    transaction:async(o,fn)=>{
      const pending=[];
      const result=await fn({receipt:async id=>receipts.get(id)||null,legacyExists:async id=>inbox.has(id),
        accounts:async()=>accounts,categories:async()=>cats,overseasShops:async()=>shops,month:async m=>get(m),
        write:async(writes,receipt,command)=>pending.push({writes,receipt,command})});
      for(const p of pending){
        for(const w of p.writes)months.set(w.month,{...get(w.month),[w.row.id]:JSON.stringify(w.row)});
        if(p.command)inbox.set(p.command.id,p.command.data);
        receipts.set(p.receipt.reference,p.receipt);
      }
      return result;
    }};
}
const all=s=>[...s.months.values()].flatMap(m=>Object.values(m).map(v=>JSON.parse(v)));
const live=s=>all(s).filter(r=>!r.x);
const balance=(s,id)=>live(s).filter(r=>r.a===id).reduce((t,r)=>t+r.m+(r.f||0),init[id]);
const twd=s=>balance(s,'cash')+balance(s,'bank')+balance(s,'card');
const run=(s,req,now=NOW)=>execute(s,'owner',req,{now,source:'claude'});
const transfer=(n,extra)=>({operation:'create',kind:'transfer',reference:ref(n),date:'2026-12-24',time:'12:00',from:'bank',to:'cash',amount:3000,...extra});
const entry=(n,item,extra={})=>({operation:'create',kind:'exp',reference:ref(n),date:'2026-12-24',time:'12:00',currency:'TWD',account:item.account,amount:item.amount,items:[item],...extra});
const item=(amount,extra={})=>({account:'card',amount,name:'品項',category:'飲食',subcategory:'午餐',...extra});
const target=r=>({id:r.id,dt:r.dt,tm:r.tm,a:r.a,amount:Math.abs(r.m)});

test('轉帳：總資產只少手續費；改金額仍守恆；刪除兩側後回到原值',async()=>{
  const s=fakeStore();
  assert.equal((await run(s,transfer(1,{fee:15}))).status,'applied');
  assert.equal(twd(s),149985);assert.equal(balance(s,'cash'),103000);assert.equal(balance(s,'bank'),46985);
  const out=live(s).find(r=>r.t==='轉出');
  assert.equal((await run(s,{operation:'edit',reference:ref(2),target:target(out),changes:{m:5000,dt:'2027-01-03'}},NOW+10)).status,'applied');
  assert.equal(twd(s),149985);assert.equal(balance(s,'cash'),105000);assert.equal(live(s).length,2);
  const moved=live(s).find(r=>r.t==='轉入');
  assert.equal((await run(s,{operation:'delete',reference:ref(3),target:target(moved)},NOW+20)).status,'applied');
  assert.equal(twd(s),150000);assert.equal(live(s).length,0);
});

test('換匯：各幣別只變動指定金額；同幣別金額不一致或缺收款金額就不寫',async()=>{
  const s=fakeStore();
  assert.equal((await run(s,transfer(1,{to:'usd',amount:3200,toAmount:100.5}))).status,'applied');
  assert.equal(balance(s,'bank'),46800);assert.equal(balance(s,'usd'),100.5);
  assert.equal((await run(s,transfer(2,{to:'usd'}))).status,'invalid_entry');
  assert.equal((await run(s,transfer(3,{toAmount:2999}))).status,'invalid_entry');
  assert.equal(live(s).length,2);
});

test('分期：直寫範圍內期數，App 打開後補齊，每期只扣一次、重送不重複',async()=>{
  const s=fakeStore();
  const req={operation:'create',kind:'installment',reference:ref(1),date:'2026-12-10',account:'card',amount:1000,count:12,start:1,name:'手機分期',category:'個人支出',subcategory:'分期'};
  assert.equal((await run(s,req)).status,'applied');
  assert.equal((await run(s,req,NOW+10)).status,'applied');
  assert.deepEqual(live(s).map(r=>r.dt).sort(),['2026-12-10','2027-01-10','2027-02-10','2027-03-10']);
  assert.equal(balance(s,'card'),-4000);
  // 用 App 本身的收件匣處理程式套用同一份指令
  const f=fixture();
  f.S.accts.push({id:'card',name:'card',cur:'TWD'});f.D.acct.set('card',f.S.accts.at(-1));
  for(const r of live(s)){f.S.recs.push({...r});f.S.byId.set(r.id,f.S.recs.at(-1))}
  f.context.addMonths=(dt,n)=>{const t=new Date(Date.UTC(+dt.slice(0,4),+dt.slice(5,7)-1+n,+dt.slice(8)));return t.toISOString().slice(0,10)};
  const [id,data]=[...s.inbox][0];
  f.context.docs=[{id,data:()=>data,ref:{id,path:'users/u/inbox/'+id}}];
  assert.equal(await f.run('executeInbox(docs)'),'applied');
  const rows=f.S.recs.filter(r=>!r.x);
  assert.equal(rows.length,12);
  assert.equal(new Set(rows.map(r=>r.id)).size,12);
  assert.equal(rows.reduce((t,r)=>t+r.m,0),-12000);
  assert.equal(f.S.rules.length,1);assert.equal(f.S.rules[0].fq,'I');
});

test('投資買入記股數、股票賣出記收入：總資產照金額增減',async()=>{
  const s=fakeStore();
  const buy=item(50000,{account:'bank',name:'2330 台積電',category:'投資',subcategory:'股票',shares:50});
  assert.equal((await run(s,entry(1,buy))).status,'applied');
  assert.deepEqual([live(s)[0].hsc,live(s)[0].hsq,live(s)[0].hsa],['2330',50,50000]);
  const sell={...entry(2,{account:'bank',amount:11000,name:'2330 台積電 10股',category:'收入',subcategory:'股票出售'}),kind:'inc'};
  assert.equal((await run(s,sell)).status,'applied');
  assert.equal(twd(s),111000);
  assert.equal((await run(s,entry(3,{...buy,shares:1.5}))).status,'invalid_entry');
  assert.equal(twd(s),111000);
});

test('海外手續費：信用卡海外店家自動加 1.5%，整組刪除後回到原值',async()=>{
  const s=fakeStore();
  assert.equal((await run(s,entry(1,item(1000),{merchant:'淘寶'}))).status,'applied');
  assert.equal(twd(s),148985);
  const fee=live(s).find(r=>r.n==='海外交易手續費');
  assert.equal(fee.m,-15);assert.equal(fee.c,'個人支出');
  assert.equal(new Set(live(s).map(r=>r.g)).size,1);
  assert.equal((await run(s,{operation:'delete',reference:ref(2),target:target(fee)},NOW+10)).status,'applied');
  assert.equal(twd(s),150000);
  // 現金或指定 overseas:false 不加
  await run(s,entry(3,item(1000,{account:'cash'}),{merchant:'淘寶'}));
  await run(s,entry(4,item(1000),{merchant:'淘寶',overseas:false}));
  assert.equal(twd(s),148000);
});

const worth=(s,id)=>live(s).filter(r=>r.a===id).reduce((t,r)=>t+(r.m+(r.f||0))*(r.xr||1),init[id]);

test('外幣消費：帳戶只減原幣×匯率（含 1.5% 手續費）；缺匯率不寫',async()=>{
  const s=fakeStore();
  const req=entry(1,item(10000),{currency:'JPY',fxRate:0.2,merchant:'淘寶'});
  assert.equal((await run(s,entry(2,item(10000),{currency:'JPY'}))).status,'invalid_entry');
  assert.equal(live(s).length,0);
  assert.equal((await run(s,req)).status,'applied');
  assert.equal(Math.round(worth(s,'card')),-2030);
});

test('折扣明細：帳戶只減折後實付；整組刪除回到原值；合計不符不寫',async()=>{
  const s=fakeStore();
  const req={operation:'create',kind:'exp',reference:ref(1),date:'2026-12-24',time:'12:00',currency:'TWD',account:'cash',amount:80,
    items:[item(100,{account:'cash'}),{account:'cash',amount:20,name:'折價券',discount:true}]};
  assert.equal((await run(s,{...req,amount:90})).status,'invalid_entry');
  assert.equal((await run(s,req)).status,'applied');
  assert.equal(balance(s,'cash'),99920);
  assert.equal(new Set(live(s).map(r=>r.g)).size,1);
  assert.equal((await run(s,{operation:'delete',reference:ref(2),target:target(live(s)[0])},NOW+10)).status,'applied');
  assert.equal(balance(s,'cash'),100000);
});

test('改分類與帳戶：總資產不變，金額只換帳戶；跨幣別帳戶拒絕',async()=>{
  const s=fakeStore();
  await run(s,entry(1,item(300,{account:'cash'})));
  const change=(n,changes)=>run(s,{operation:'edit',reference:ref(n),target:target(live(s)[0]),changes},NOW+n);
  assert.equal((await change(2,{a:'bank',c:'個人支出',s:'手續費'})).status,'applied');
  assert.equal(balance(s,'cash'),100000);assert.equal(balance(s,'bank'),49700);assert.equal(twd(s),149700);
  assert.equal((await change(3,{a:'usd'})).status,'unsupported');
  assert.equal((await change(4,{c:'沒有'})).status,'invalid_edit');
  assert.equal(twd(s),149700);
});

test('ChatGPT 預設行為不變，extended 才能轉帳',async()=>{
  const s=fakeStore(),go=extended=>execute(s,'owner',transfer(1),{now:NOW,source:'chatgpt',extended});
  assert.equal((await go(false)).status,'invalid_entry');
  assert.equal((await go(true)).status,'applied');
  assert.ok(live(s).every(r=>r.tg==='chatgpt'));
});
