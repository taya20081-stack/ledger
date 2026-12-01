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
  const fetch = async (url,options) => {
    assert.equal(options.headers.authorization,'Bearer synthetic_token');
    const path = new URL(url).pathname;
    const input = options.body ? JSON.parse(options.body) : null;
    calls.push({path,input});
    const deny=()=>Response.json({error:{status:'PERMISSION_DENIED',message:'private details'}},{status:403});
    if (path.endsWith(':commit')) {
      if (denyStage==='commit') return deny();
      assert.equal(input.transaction,undefined);
      assert.equal(input.writes.length,4);
      const [monthly,receipt,...verification]=input.writes;
      assert.deepEqual(monthly.updateMask.fieldPaths,['r.`ib_sample_001_0`','r.`ib_sample_001_1`']);
      assert.deepEqual(monthly.currentDocument,{updateTime:'2026-01-01T12:00:00Z'});
      assert.deepEqual(receipt.currentDocument,{exists:false});
      assert.deepEqual(verification,[
        {verify:prefix+'/inbox/'+command.reference,currentDocument:{exists:false}},
        {verify:prefix+'/kv/botinfo',currentDocument:{updateTime:'2026-01-01T12:00:00Z'}},
      ]);
      const fields=docs.get(month).fields.r.mapValue.fields;
      Object.assign(fields,monthly.update.fields.r.mapValue.fields);
      docs.set(receipt.update.name,{fields:receipt.update.fields});
      return Response.json({});
    }
    assert.ok(!path.includes(':beginTransaction')&&!path.includes(':rollback'));
    const pathName=path.slice(path.indexOf('/v1/')+4);
    assert.ok(pathName.startsWith(prefix+'/'));
    const readStage=pathName.endsWith('/kv/botinfo')?'read_catalog':
      pathName.includes('/direct_receipts/')?'read_receipt':
      pathName.includes('/inbox/')?'read_inbox':
      calls.some(({path})=>path.endsWith(':commit'))?'readback':'read_month';
    if (denyStage===readStage) return deny();
    return docs.has(pathName)?Response.json({name:pathName,updateTime:'2026-01-01T12:00:00Z',...docs.get(pathName)}):
      Response.json({}, {status:404});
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
  assert.ok(calls.every(({path})=>!path.endsWith(':beginTransaction')));
  assert.ok(calls.every(({path})=>!path.endsWith(':commit')));
});

test('permission failures report the operation stage without returning Firestore details',async()=>{
  const stages=['read_receipt','read_inbox','read_catalog','read_month','commit','readback'];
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
