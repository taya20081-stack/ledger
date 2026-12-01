'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {createRestStore} = require('../connector/v4-firestore-adapter.cjs');
const {execute} = require('../connector/v4-direct-core.cjs');

const owner = 'synthetic_owner';
const command = {
  operation:'create', reference:'sample_001', kind:'exp', date:'2026-11-26', time:'12:00',
  amount:50, currency:'TWD', account:'test_account',
  items:[{name:'測試商品',category:'測試分類',subcategory:'',amount:25},{name:'測試商品二',category:'測試分類',subcategory:'',amount:25}],
};

function fakeFirestore({denyStage} = {}) {
  const calls = [];
  const prefix = 'projects/money-app-54e0d/databases/(default)/documents/users/' + owner;
  const asString = value => ({stringValue:JSON.stringify(value)});
  const month = prefix + '/mon/2026-11';
  const docs = new Map([
    [prefix + '/kv/botinfo',{fields:{
      accts:asString([{id:'test_account',cur:'TWD'}]),
      cats:asString({exp:[{n:'測試分類',subs:[]}]}),
    }}],
    [month,{fields:{r:{mapValue:{fields:{existing:asString({id:'existing'})}}}}}],
  ]);
  const fetch = async (url, options) => {
    assert.equal(options.headers.authorization, 'Bearer synthetic_token');
    const path = new URL(url).pathname;
    const input = options.body ? JSON.parse(options.body) : null;
    calls.push({path,input});
    const deny = () => Response.json({error:{status:'PERMISSION_DENIED',message:'private details'}},{status:403});
    if (path.endsWith(':beginTransaction')) {
      return denyStage==='begin_transaction' ? deny() : Response.json({transaction:'test_transaction'});
    }
    if (path.endsWith(':rollback')) return Response.json({});
    if (path.endsWith(':batchGet')) {
      const [name] = input.documents;
      assert.ok(name.startsWith(prefix + '/'));
      assert.equal(input.transaction,'test_transaction');
      const readStage = name.endsWith('/kv/botinfo') ? 'read_catalog' :
        name.includes('/direct_receipts/') ? 'read_receipt' :
        name.includes('/inbox/') ? 'read_inbox' : 'read_month';
      if (denyStage===readStage) return deny();
      return Response.json([docs.has(name) ? {found:{name,...docs.get(name)}} : {missing:name}]);
    }
    if (path.endsWith(':commit')) {
      if (denyStage==='commit') return deny();
      assert.equal(input.transaction,'test_transaction');
      assert.equal(input.writes.length,2);
      const [monthly,receipt] = input.writes;
      assert.deepEqual(monthly.updateMask.fieldPaths,['r.`ib_sample_001_0`','r.`ib_sample_001_1`']);
      assert.deepEqual(receipt.currentDocument,{exists:false});
      const fields = docs.get(month).fields.r.mapValue.fields;
      Object.assign(fields,monthly.update.fields.r.mapValue.fields);
      docs.set(receipt.update.name,{fields:receipt.update.fields});
      return Response.json({});
    }
    assert.ok(path.endsWith('/users/' + owner + '/mon/2026-11'));
    return denyStage==='readback' ? deny() : Response.json(docs.get(month));
  };
  return {store:createRestStore({owner,idToken:'synthetic_token',fetch}),calls,docs,month};
}

test('REST transaction merges split rows, records one receipt, and reads the commit back',async()=>{
  const {store,calls,docs,month}=fakeFirestore();
  const result=await execute(store,owner,command,{now:1000});
  assert.equal(result.status,'applied');
  assert.equal(result.verified,true);
  assert.deepEqual(result.recordIds,['ib_sample_001_0','ib_sample_001_1']);
  assert.deepEqual(Object.keys(docs.get(month).fields.r.mapValue.fields),['existing',...result.recordIds]);
  assert.deepEqual(await execute(store,owner,command,{now:2000}),result);
  assert.equal(calls.filter(({path})=>path.endsWith(':commit')).length,1);
  assert.ok(calls.filter(({path})=>path.endsWith('/mon/2026-11')).length>=2);
});

test('a denied month read does not trigger a commit or another owner request',async()=>{
  const {store,calls}=fakeFirestore({denyStage:'read_month'});
  await assert.rejects(store.readMonth('another_owner','2026-11'),/Owner mismatch/);
  assert.equal(calls.length,0);
  const result=await execute(store,owner,command);
  assert.equal(result.status,'permission_denied');
  assert.equal(result.verified,false);
  assert.ok(calls.some(({path})=>path.endsWith(':rollback')));
  assert.ok(calls.every(({path})=>!path.endsWith(':commit')));
});

test('permission failures report the operation stage without returning Firestore details',async()=>{
  const stages=['begin_transaction','read_receipt','read_inbox','read_catalog','read_month','commit','readback'];
  for (const stage of stages) {
    const {store,calls,docs}=fakeFirestore({denyStage:stage});
    const result=await execute(store,owner,command);
    assert.equal(result.status,stage==='readback' ? 'committed_unverified' : 'permission_denied');
    assert.equal(result.stage,stage);
    assert.equal(result.reference,command.reference);
    assert.equal(result.verified,false);
    assert.ok(!JSON.stringify(result).includes('private details'));
    assert.equal(calls.filter(({path})=>path.endsWith(':commit')).length,['commit','readback'].includes(stage)?1:0);
    assert.equal([...docs.keys()].filter(name=>name.includes('/direct_receipts/')).length,stage==='readback'?1:0);
  }
});
