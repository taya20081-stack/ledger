'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readLedger}=require('../scripts/claude-ledger-search.cjs');

const owner='example_owner';
const bot='example_claude';
const encoded=Buffer.from(JSON.stringify({sub:bot,aud:'money-app-54e0d'})).toString('base64url');
const env={LEDGER_OWNER_UID:owner,FIREBASE_BOT_UID:bot,FIREBASE_ID_TOKEN:'fixture.'+encoded+'.fixture'};

test('Claude requires a date or a complete date range before making any service request',async()=>{
  const request=()=>assert.fail('Unexpected request without a date scope');
  for (const args of [{name:'測試'}, {from:'2026-01-24'}, {date:'2026-02-29'}]) {
    assert.equal((await readLedger(args,env,request)).status,'date_range_required');
  }
});

const grantFor=(month,expires)=>Response.json({fields:{month:{stringValue:month},expiresAt:{timestampValue:new Date(expires).toISOString()}}});

test('Claude reads only the granted month document, returns five matches and logs the read',async()=>{
  const now=Date.parse('2024-02-29T12:00:00+08:00');
  const paths=[];let logged=null;
  const result=await readLedger({month:'2024-02',merchant:'測試商家'},env,async (url,options)=>{
    assert.equal(options.headers.authorization,'Bearer '+env.FIREBASE_ID_TOKEN);
    if (url.endsWith(':commit')) {logged=JSON.parse(options.body);return Response.json({})}
    assert.equal(options.method,undefined);
    paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
    if (url.endsWith('/ai_grants/claude')) return grantFor('2024-02',now+30*60e3);
    if (url.endsWith('/kv/botinfo')) return Response.json({fields:{accts:{stringValue:'[]'}}});
    assert.ok(url.endsWith('/mon/2024-02'));
    const records=Object.fromEntries(Array.from({length:6},(_,index)=>{
      const id='test_'+index;
      return [id,{stringValue:JSON.stringify({id,dt:'2024-02-29',tm:'12:34',n:'測試商品',sh:'測試商家',m:-100})}];
    }));
    return Response.json({fields:{r:{mapValue:{fields:records}}}});
  },now);
  assert.equal(result.verified,true);
  assert.equal(result.total,6);
  assert.equal(result.rows.length,5);
  assert.equal(result.read_logged,true);
  assert.deepEqual(paths,['/ai_grants/claude','/kv/botinfo','/mon/2024-02']);
  assert.deepEqual(logged.writes[0].update.fields,{bot:{stringValue:'claude'},month:{stringValue:'2024-02'}});
  assert.equal(logged.writes[0].updateTransforms[0].setToServerValue,'REQUEST_TIME');
});

test('Claude does not read the ledger without a matching, unexpired grant',async()=>{
  const now=Date.parse('2026-12-01T00:30:00+08:00');
  const tooMany=()=>assert.fail('Unexpected request for a multi-month range');
  assert.equal((await readLedger({from:'2026-11-30',to:'2026-12-01'},env,tooMany,now)).status,'date_range_too_large');
  for (const grant of [
    ()=>new Response('',{status:404}),                        // 沒有授權
    ()=>grantFor('2026-11',now+60e3),                          // 授權的是別的月份
    ()=>grantFor('2026-12',now-1000),                          // 已過期
    ()=>new Response('',{status:403}),                         // 規則拒絕讀授權
  ]) {
    const paths=[];
    const result=await readLedger({date:'2026-12-01'},env,async url=>{
      paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
      if (url.endsWith('/ai_grants/claude')) return grant();
      assert.fail('Ledger read without a grant: '+url);
    },now);
    assert.equal(result.status,'grant_required');
    assert.equal(result.month,'2026-12');
    assert.match(result.message,/請使用者先在 App/);
    assert.deepEqual(paths,['/ai_grants/claude']);
  }
});
