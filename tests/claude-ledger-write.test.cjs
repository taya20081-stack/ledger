'use strict';
// 直寫帳本的資產守恆：交易後總資產＝交易前＋本次宣告的金額；失敗與重送不得改變總資產。
const test=require('node:test');
const assert=require('node:assert/strict');
const {execute}=require('../connector/v4-direct-core.cjs');
const {writeLedger}=require('../scripts/claude-ledger-write.cjs');

const init={cash:1000,bank:5000};
const accounts=new Map(Object.keys(init).map(id=>[id,{id,cur:'TWD',name:id,arch:false}]));
const cats={exp:[{n:'飲食',subs:['午餐','甜點']}],inc:[{n:'收入',subs:['其它']}]};
const ref=n=>'claude_'+String(n).padStart(36,'0');

function fakeStore({shops=[],failWrite}={}){
  const months=new Map(),receipts=new Map();
  const get=m=>structuredClone(months.get(m)||{});
  return {
    months,
    isTransient:()=>false,
    readMonth:async(o,m)=>get(m),
    transaction:async(o,fn)=>{
      const pending=[];
      const result=await fn({
        receipt:async id=>receipts.get(id)||null,
        legacyExists:async()=>false,
        accounts:async()=>accounts,
        categories:async()=>cats,
        overseasShops:async()=>shops,
        month:async m=>get(m),
        write:async(writes,receipt)=>{
          if(failWrite)throw Object.assign(new Error('denied'),{code:'PERMISSION_DENIED'});
          pending.push({writes,receipt});
        },
      });
      for(const p of pending){
        for(const w of p.writes)months.set(w.month,{...get(w.month),[w.row.id]:JSON.stringify(w.row)});
        receipts.set(p.receipt.reference,p.receipt);
      }
      return result;
    },
  };
}
const rows=store=>[...store.months.values()].flatMap(m=>Object.values(m).map(v=>JSON.parse(v))).filter(r=>!r.x);
const total=store=>rows(store).reduce((s,r)=>s+r.m,Object.values(init).reduce((a,b)=>a+b,0));
const item=(amount,account='cash')=>({account,amount,name:'品項',category:'飲食',subcategory:'午餐'});
const create=(n,items,extra={})=>({operation:'create',kind:'exp',date:'2026-12-24',time:'12:30',reference:ref(n),currency:'TWD',account:'cash',amount:items.reduce((s,q)=>s+q.amount,0),items,...extra});
const run=(store,req,now=1000)=>execute(store,'owner',req,{now,source:'claude'});
const target=r=>({dt:r.dt,tm:r.tm,a:r.a,amount:Math.abs(r.m),id:r.id,t:r.t,c:r.c,s:r.s,n:r.n});

test('支出、收入、跨帳戶拆帳：總資產只變動宣告的金額，來源標記 claude',async()=>{
  const store=fakeStore();
  assert.equal((await run(store,create(1,[item(110)]))).status,'applied');
  assert.equal(total(store),5890);
  assert.equal((await run(store,create(2,[item(200),item(69,'bank')]))).status,'applied');
  assert.equal(total(store),5621);
  const inc={...create(3,[{...item(500,'bank'),category:'收入',subcategory:'其它'}]),kind:'inc'};
  assert.equal((await run(store,inc)).status,'applied');
  assert.equal(total(store),6121);
  assert.ok(rows(store).every(r=>r.tg==='claude'));
});

test('重送同一 reference 不重複扣款；合計不符、寫入被拒時總資產不變',async()=>{
  const store=fakeStore(),req=create(1,[item(110)]);
  await run(store,req);await run(store,req,2000);
  assert.equal(total(store),5890);
  assert.equal((await run(store,{...create(2,[item(50)]),amount:60})).status,'invalid_entry');
  assert.equal(total(store),5890);
  const denied=fakeStore({failWrite:true});
  assert.equal((await run(denied,req)).status,'permission_denied');
  assert.equal(total(denied),6000);
});

test('改金額、跨月改日期、刪除：總資產只反映差額，刪除後回到原值',async()=>{
  const store=fakeStore();
  await run(store,create(1,[item(300)]));
  const edit=(n,changes)=>run(store,{operation:'edit',reference:ref(n),target:target(rows(store)[0]),changes},3000+n);
  assert.equal((await edit(2,{m:269})).status,'applied');
  assert.equal(total(store),5731);
  assert.equal(rows(store)[0].ae,'claude');
  assert.equal((await edit(3,{dt:'2027-01-02'})).status,'applied');
  assert.equal(total(store),5731);
  assert.equal(rows(store).length,1);
  const del={operation:'delete',reference:ref(4),target:target(rows(store)[0])};
  assert.equal((await run(store,del,9000)).status,'applied');
  assert.equal(total(store),6000);
});

test('海外店家不直寫（App 才會加手續費）',async()=>{
  const store=fakeStore({shops:['淘寶']});
  assert.equal((await run(store,create(1,[item(100)],{merchant:'淘寶'}))).status,'unsupported');
  assert.equal(total(store),6000);
});

test('reference 格式不對就不登入、不寫入',async()=>{
  const r=await writeLedger({operation:'create',reference:'abc'},{},()=>{throw new Error('不該連線')});
  assert.equal(r.status,'invalid_request');
});
