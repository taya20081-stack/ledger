'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createPlan,execute,search}=require('../connector/v4-direct-core.cjs');
const accounts=new Map([['cash',{id:'cash',cur:'TWD',name:'現金',arch:false}]]);
const cats={exp:[{n:'飲食',subs:['午餐']}],inc:[{n:'收入',subs:['其它']}]};
const entry=(reference='safe_001')=>({operation:'create',kind:'exp',date:'2026-12-01',time:'12:30',reference,currency:'TWD',account:'cash',amount:110,items:[{account:'cash',amount:110,name:'測試午餐',category:'飲食',subcategory:'午餐'}]});
function fakeStore(){
 const months=new Map(),receipts=new Map(),legacy=new Set();
 const get=m=>months.get(m)||{};
 const store={
  months,receipts,legacy,
  isTransient:()=>false,
  readMonth:async(owner,m)=>{assert.equal(owner,'test_owner');return structuredClone(get(m))},
  transaction:async(owner,fn)=>{
   assert.equal(owner,'test_owner');
   const pending=[];
   const tx={
    receipt:async id=>receipts.get(id)||null,
    legacyExists:async id=>legacy.has(id),
    accounts:async()=>accounts,
    categories:async()=>cats,
    month:async m=>structuredClone(get(m)),
    write:async(writes,receipt)=>pending.push({writes,receipt})
   };
   const result=await fn(tx);
   for(const p of pending){
    for(const w of p.writes){
     const value={...get(w.month),[w.row.id]:JSON.stringify(w.row)};
     months.set(w.month,value);
    }
    receipts.set(p.receipt.reference,p.receipt);
   }
   return result;
  }
 };
 return store;
}
test('create plan validates amount, account and category',()=>{
 assert.equal(createPlan(entry(),accounts,cats,100).status,'planned');
 assert.equal(createPlan({...entry(),amount:109},accounts,cats,100).status,'invalid_entry');
 assert.equal(createPlan({...entry(),account:'missing',items:[{...entry().items[0],account:'missing'}]},accounts,cats,100).status,'invalid_entry');
 assert.equal(createPlan({...entry(),date:'2026-02-30'},accounts,cats,100).status,'invalid_entry');
});
test('closed-app direct create returns verified server readback',async()=>{
 const store=fakeStore(),r=await execute(store,'test_owner',entry(),{now:1000});
 assert.equal(r.status,'applied');assert.equal(r.verified,true);
 assert.equal(JSON.parse(store.months.get('2026-12')['ib_safe_001']).n,'測試午餐');
});
test('idempotent replay uses same receipt and does not duplicate',async()=>{
 const store=fakeStore(),req=entry();
 assert.equal((await execute(store,'test_owner',req,{now:1000})).status,'applied');
 assert.equal((await execute(store,'test_owner',req,{now:2000})).status,'applied');
 assert.equal(Object.keys(store.months.get('2026-12')).length,1);
 assert.equal(store.receipts.size,1);
});
test('same reference with altered payload is a conflict',async()=>{
 const store=fakeStore(),req=entry();
 await execute(store,'test_owner',req,{now:1000});
 const r=await execute(store,'test_owner',{...req,amount:120,items:[{...req.items[0],amount:120}]});
 assert.equal(r.status,'conflict');assert.equal(r.verified,false);
});
test('legacy queued command blocks direct replay',async()=>{
 const store=fakeStore();store.legacy.add('safe_001');
 const r=await execute(store,'test_owner',entry());
 assert.equal(r.status,'conflict');
 assert.equal(store.months.size,0);
});
test('server readback mismatch is not reported as applied',async()=>{
 const store=fakeStore();
 store.readMonth=async()=>({});
 const r=await execute(store,'test_owner',entry(),{now:1000});
 assert.equal(r.status,'committed_unverified');assert.equal(r.verified,false);
});
test('search limits results to five, excludes tombstones',()=>{
 const records=Array.from({length:8},(_,i)=>({id:'r'+i,dt:'2026-12-01',tm:'12:30',a:'cash',n:'午餐',m:-100,t:'支出',c:'飲食',s:'午餐'}));
 records[7].x=1;
 const r=search({name:'午餐'},records,accounts);
 assert.equal(r.total,7);assert.equal(r.rows.length,5);
});

test('deleting an exact ordinary record leaves a verified versioned tombstone',async()=>{
 const store=fakeStore();
 await execute(store,'test_owner',entry(),{now:1000});
 const request={operation:'delete',reference:'delete_001',target:{id:'ib_safe_001',dt:'2026-12-01',tm:'12:30',a:'cash',amount:110}};
 const result=await execute(store,'test_owner',request,{now:900});
 assert.deepEqual(result,{status:'applied',verified:true,reference:'delete_001',recordIds:['ib_safe_001']});
 assert.deepEqual(JSON.parse(store.months.get('2026-12').ib_safe_001),{id:'ib_safe_001',x:1,dt:'2026-12-01',u:1001});
 assert.deepEqual(await execute(store,'test_owner',request),result);
});

test('search ignores an older copy after a record has moved or been deleted',()=>{
 const old={id:'old',dt:'2026-12-01',tm:'12:30',a:'cash',n:'測試餐點',m:-100,t:'支出',u:1};
 assert.equal(search({name:'測試餐點'},[JSON.stringify(old),{id:'old',x:1,u:2}],accounts).total,0);
});
