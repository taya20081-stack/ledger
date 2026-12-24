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

test('Claude reads only M-1 to M+3 in Taiwan time and at most five months',async()=>{
  const request=()=>assert.fail('Unexpected request outside the readable window');
  const now=Date.parse('2026-12-01T00:30:00+08:00'); // UTC 仍是 11/30，台灣已是 12/01
  assert.equal((await readLedger({from:'2026-11-01',to:'2027-04-01'},env,request,now)).status,'date_range_too_large');
  const window={status:'date_out_of_window',allowed_months:['2026-11','2027-03']};
  assert.deepEqual(await readLedger({month:'2026-10'},env,request,now),window);
  assert.deepEqual(await readLedger({date:'2027-04-01'},env,request,now),window);
  const paths=[];
  const result=await readLedger({from:'2026-11-01',to:'2027-03-31'},env,async url=>{
    paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
    if (url.endsWith('/kv/botinfo')) return Response.json({fields:{accts:{stringValue:'[]'}}});
    return Response.json({fields:{}});
  },now);
  assert.equal(result.status,'found');
  assert.deepEqual(paths.sort(),['/kv/botinfo',...['2026-11','2026-12','2027-01','2027-02','2027-03'].map(m=>'/mon/'+m)]);
});

test('Claude reads the category catalog without a date and only touches kv/botinfo',async()=>{
  const paths=[];
  const result=await readLedger({catalog:true},env,async url=>{
    paths.push(new URL(url).pathname.split('/users/'+owner)[1]);
    return Response.json({fields:{
      cats:{stringValue:JSON.stringify({exp:[{n:'飲食',subs:['早餐','午餐']}],inc:[{n:'薪資',subs:['本薪']}]})},
      accts:{stringValue:JSON.stringify([{id:'a1',name:'現金',cur:'TWD',grp:'cash'}])},
      projs:{stringValue:JSON.stringify([{n:'BMB-0830',done:false}])},
      inboxRejected:{mapValue:{fields:{k1:{stringValue:'{"id":"old","at":1}'},k2:{stringValue:'{"id":"new","at":2}'}}}},
    }});
  });
  assert.deepEqual(paths,['/kv/botinfo']);
  assert.deepEqual(result.catalog.projects,[{n:'BMB-0830',done:false}]);
  assert.deepEqual(result.rejected.map(r=>r.id),['new','old']);
  assert.equal(result.status,'found');
  assert.deepEqual(result.catalog.expense,[{n:'飲食',subs:['早餐','午餐']}]);
  assert.deepEqual(result.catalog.income,[{n:'薪資',subs:['本薪']}]);
  assert.equal(result.catalog.accounts[0].id,'a1');
  assert.equal((await readLedger({catalog:true,name:'x'},env,()=>assert.fail('no request'))).status,'date_range_required');
});

test('Claude 可用發票號碼查詢既有記錄（預覽前重複提醒），格式不符直接拒絕',async()=>{
  const now=Date.parse('2026-12-03T12:00:00+08:00');
  const request=async url=>{
    if (url.endsWith('/kv/botinfo')) return Response.json({fields:{accts:{stringValue:'[]'}}});
    const rows=[
      {id:'a',dt:'2026-12-01',tm:'10:00',n:'牛奶',sh:'全家',m:-60,tg:'inv:AB12345678',g:'g1'},
      {id:'b',dt:'2026-12-01',tm:'10:00',n:'麵包',sh:'全家',m:-40,tg:'inv:AB12345678',g:'g1'},
      {id:'c',dt:'2026-12-02',tm:'11:00',n:'藥',sh:'藥局',m:-350,inv:'CD87654321'},
      {id:'d',dt:'2026-12-02',tm:'12:00',n:'午餐',sh:'餐廳',m:-120}];
    return Response.json({fields:{r:{mapValue:{fields:Object.fromEntries(rows.map(r=>[r.id,{stringValue:JSON.stringify(r)}]))}}}});
  };
  const qr=await readLedger({month:'2026-12',invoice:'AB-12345678'},env,request,now);
  assert.equal(qr.total,2);
  assert.deepEqual(qr.rows.map(r=>[r.date,r.amount,r.invoice,r.group]),[['2026-12-01',60,'AB12345678','g1'],['2026-12-01',40,'AB12345678','g1']]);
  const chatgpt=await readLedger({month:'2026-12',invoice:'cd87654321'},env,request,now);
  assert.equal(chatgpt.total,1);
  assert.equal((await readLedger({month:'2026-12',invoice:'ZZ00000000'},env,request,now)).total,0);
  assert.equal((await readLedger({month:'2026-12',invoice:'12345678'},env,request,now)).status,'invalid_search');
});
