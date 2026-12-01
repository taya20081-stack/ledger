const assert = require('node:assert/strict');
const {createRestStore} = require('../../../connector/v4-firestore-adapter.cjs');
const {execute,search} = require('../../../connector/v4-direct-core.cjs');

const owner='synthetic_owner';
const root='http://127.0.0.1:8286/v1/projects/demo-ledger-v4/databases/(default)/documents';
const mockToken=sub=>['eyJhbGciOiJub25lIn0',Buffer.from(JSON.stringify({sub,user_id:sub,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600,aud:'demo-ledger-v4'})).toString('base64url'),''].join('.');
const stored=value=>({stringValue:JSON.stringify(value)});
const account={id:'test_account',name:'測試帳戶',cur:'TWD'};
async function fetchLocal(url,options){
  const endpoint=root+url.split('/documents')[1];
  const response=await fetch(endpoint,{...options,body:options.body?.replaceAll('projects/money-app-54e0d','projects/demo-ledger-v4')});
  const output=await response.text();
  if(!response.ok&&response.status!==404)console.error(endpoint,response.status,output.slice(0,600));
  return new Response(output.replaceAll('projects/demo-ledger-v4','projects/money-app-54e0d'),{status:response.status});
}
const store=createRestStore({owner,idToken:mockToken('synthetic_chatgpt'),fetch:fetchLocal});

async function run(){
  const seed=await fetch(root+'/users/'+owner+'/kv?documentId=botinfo',{
    method:'POST',
    headers:{authorization:'Bearer '+mockToken(owner),'content-type':'application/json'},
    body:JSON.stringify({fields:{accts:stored([account]),cats:stored({exp:[{n:'測試分類',subs:[]}]})}}),
  });
  assert.equal(seed.status,200,await seed.text());
  const request={operation:'create',reference:'chatgpt_test_1',kind:'exp',date:'2026-11-26',time:'12:00',amount:50,
    currency:'TWD',account:'test_account',items:[{name:'測試商品',category:'測試分類',subcategory:'',amount:50}]};
  const created=await execute(store,owner,request);
  assert.equal(created.status,'applied',JSON.stringify(created));
  assert.deepEqual(await execute(store,owner,request),created);
  const target={id:created.recordIds[0],a:'test_account',dt:request.date,tm:request.time,amount:50};
  const edit=await execute(store,owner,{operation:'edit',reference:'chatgpt_test_2',target,changes:{dt:'2026-12-01',sh:'測試商家'}});
  assert.equal(edit.status,'applied',JSON.stringify(edit));
  assert.equal(JSON.parse((await store.readMonth(owner,'2026-11'))[target.id]).x,1);
  const accounts=new Map([[account.id,account]]);
  const December=await store.readMonth(owner,'2026-12');
  assert.equal(search({merchant:'測試商家'},Object.values(December),accounts).total,1);
  const deleted=await execute(store,owner,{operation:'delete',reference:'chatgpt_test_3',target:{...target,dt:'2026-12-01'}});
  assert.equal(deleted.status,'applied',JSON.stringify(deleted));
  const after=await store.readMonth(owner,'2026-12');
  assert.equal(search({merchant:'測試商家'},Object.values(after),accounts).total,0);
  for (const bot of ['synthetic_chatgpt','synthetic_claude']) {
    const headers={authorization:'Bearer '+mockToken(bot)};
    assert.equal((await fetch(root+'/users/'+owner+'/mon/2026-12',{headers})).status,200);
    for (const path of ['/users/'+owner+'/mon','/users/another_owner/mon/2026-12','/users/'+owner+'/mon/2026-13']) {
      assert.equal((await fetch(root+path,{headers})).status,403);
    }
  }
  const claudeDenied=await fetch(root+'/users/'+owner+'/mon/2026-12',{
    method:'DELETE',headers:{authorization:'Bearer '+mockToken('synthetic_claude')},
  });
  assert.equal(claudeDenied.status,403);
  const claude=await fetch(root+'/users/'+owner+'/inbox?documentId=claude_test_1',{
    method:'POST',headers:{authorization:'Bearer '+mockToken('synthetic_claude'),'content-type':'application/json'},
    body:JSON.stringify({fields:{kind:{stringValue:'exp'}}}),
  });
  assert.equal(claude.status,200,await claude.text());
  console.log('Firestore emulator passed: closed-App create, replay, cross-month edit, search, delete, both bots can get an explicit month, listing and cross-owner access are denied, and Claude can still enqueue.');
}
run().catch(error=>{console.error(error);process.exitCode=1});
