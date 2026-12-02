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

test('Claude reads only the specified month document and returns five distinct matches',async()=>{
  const paths=[];
  const result=await readLedger({month:'2024-02',merchant:'測試商家'},env,async (url,options)=>{
    assert.equal(options.method,undefined);
    assert.equal(options.headers.authorization,'Bearer '+env.FIREBASE_ID_TOKEN);
    paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
    if (url.endsWith('/kv/botinfo')) return Response.json({fields:{accts:{stringValue:'[]'}}});
    assert.ok(url.endsWith('/mon/2024-02'));
    const records=Object.fromEntries(Array.from({length:6},(_,index)=>{
      const id='test_'+index;
      return [id,{stringValue:JSON.stringify({id,dt:'2024-02-29',tm:'12:34',n:'測試商品',sh:'測試商家',m:-100})}];
    }));
    return Response.json({fields:{r:{mapValue:{fields:records}}}});
  },Date.parse('2024-02-29T12:00:00+08:00'));
  assert.equal(result.verified,true);
  assert.equal(result.total,6);
  assert.equal(result.rows.length,5);
  assert.deepEqual(paths,['/kv/botinfo','/mon/2024-02']);
});

test('Claude reads at most two months and only the previous and current month in Taiwan time',async()=>{
  const request=()=>assert.fail('Unexpected request outside the readable window');
  const now=Date.parse('2026-12-01T00:30:00+08:00'); // UTC 仍是 11/30，台灣已是 12/01
  assert.equal((await readLedger({from:'2026-10-01',to:'2026-12-01'},env,request,now)).status,'date_range_too_large');
  assert.deepEqual(await readLedger({month:'2026-09'},env,request,now),{status:'date_out_of_window',allowed_months:['2026-11','2026-12']});
  assert.equal((await readLedger({date:'2027-01-01'},env,request,now)).status,'date_out_of_window');
  assert.equal((await readLedger({date:'2026-10-31'},env,request,now)).status,'date_out_of_window');
  const paths=[];
  const result=await readLedger({from:'2026-11-30',to:'2026-12-01'},env,async url=>{
    paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
    if (url.endsWith('/kv/botinfo')) return Response.json({fields:{accts:{stringValue:'[]'}}});
    return Response.json({fields:{}});
  },now);
  assert.equal(result.status,'found');
  assert.deepEqual(paths.sort(),['/kv/botinfo','/mon/2026-11','/mon/2026-12']);
});
