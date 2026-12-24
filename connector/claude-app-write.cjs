'use strict';
// 週期、餘額調整、持股、黃金、改名、範圍外舊紀錄：讀整本帳本，用 App 本身的邏輯算出變更，一次提交。
// 提交前備份所有會被覆蓋的原值；任何讀過的文件被改過就整批重算。
const {createHash}=require('node:crypto');
const {runApp}=require('./claude-app-runner.cjs');

const database='projects/money-app-54e0d/databases/(default)';
const endpoint='https://firestore.googleapis.com/v1/'+database+'/documents';
const KINDS=['exp','inc','edit','del','updrule','delrule','bal','hold','gold','rensub','rename_all','rename_shop','renproj','mvproj','clrshop','osshop'];
const READ_KV=['accts','cats','rules','tpls','settings'];
const WRITE_KV=['cats','rules','tpls','settings'];
const FIRST_YEAR=2000,YEARS_AHEAD=10,MAX_WRITES=500;

const parse=v=>{try{return JSON.parse(v)}catch(e){return null}};
const stable=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort()):x);
function allMonths(now){
  const last=new Date(now+8*3600e3).getUTCFullYear()+YEARS_AHEAD,out=[];
  for(let y=FIRST_YEAR;y<=last;y++)for(let m=1;m<=12;m++)out.push(y+'-'+String(m).padStart(2,'0'));
  return out;
}

async function appWrite(req,{owner,idToken,fetch:request=globalThis.fetch,now=Date.now(),run=runApp,backup,rates,attempts=3}){
  const reference=req?.reference,command=req?.command;
  const fail=(status,reason,extra)=>({status,reason,verified:false,reference,...extra});
  if(!/^claude_[0-9a-f]{36}$/.test(reference??'')||!command||!KINDS.includes(command.kind))return fail('invalid_request','reference or command.kind is not supported');
  if(typeof backup!=='function')return fail('invalid_request','backup is required');
  const hash=createHash('sha256').update(stable(command)).digest('hex');
  const root='users/'+owner,name=p=>database+'/documents/'+root+'/'+p;

  async function rest(path,body){
    const response=await request(endpoint+path,{method:'POST',signal:AbortSignal.timeout(30000),
      headers:{authorization:'Bearer '+idToken,'content-type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok){
      const details=await response.json().catch(()=>({}));
      throw Object.assign(new Error('Firestore request failed'),{code:details.error?.status,httpStatus:response.status});
    }
    return response.json();
  }
  async function getAll(paths){
    const found=new Map(paths.map(p=>[p,null]));
    for(const item of await rest(':batchGet',{documents:paths.map(name)}))if(item.found)found.set(item.found.name.slice(name('').length),item.found);
    return found;
  }
  const rowsOf=doc=>Object.fromEntries(Object.entries(doc?.fields?.r?.mapValue?.fields??{}).map(([id,v])=>[id,v.stringValue]));
  const receiptPath='direct_receipts/'+reference;
  const done=receipt=>receipt.hash===hash
    ?{status:'applied',verified:true,reference,recordIds:receipt.recordIds,keys:receipt.keys,messages:receipt.messages}
    :fail('conflict','Reference payload changed');

  try{
    for(let attempt=1;;attempt++){
      const head=await getAll([receiptPath,'inbox/'+reference,...READ_KV.map(k=>'kv/'+k)]);
      if(head.get(receiptPath))return done(JSON.parse(head.get(receiptPath).fields.json.stringValue));
      if(head.get('inbox/'+reference))return fail('conflict','Legacy command exists; reconcile first');
      const months=await getAll(allMonths(now).map(m=>'mon/'+m));
      const kv={};
      for(const k of READ_KV){const v=parse(head.get('kv/'+k)?.fields?.j?.stringValue);if(v)kv[k]=v}
      if(!kv.accts?.length||!kv.cats)return fail('read_failed','Ledger settings are missing');
      const recs=[],originals=new Map();
      for(const [path,doc] of months)for(const [id,json] of Object.entries(rowsOf(doc))){
        const r=parse(json);if(!r)return fail('read_failed','Unreadable record',{recordId:id});
        originals.set(path+'/'+id,json);recs.push({...r,id});
      }
      const out=await run({recs,kv,rates,command:{...command,src:'claude'},reference});
      if(out.status!=='applied')return fail('rejected',out.status,{messages:out.messages});
      const blocked=Object.keys(out.kv).filter(k=>![...WRITE_KV,'sellers'].includes(k));
      if(blocked.length)return fail('needs_app','Command changes data the bot cannot write',{keys:blocked});
      const keys=Object.keys(out.kv).filter(k=>WRITE_KV.includes(k)&&stable(out.kv[k])!==stable(kv[k]));
      if(!out.rows.length&&!keys.length)return fail('no_change','Nothing to write',{messages:out.messages});

      const byMonth=new Map();
      for(const row of out.rows){
        const path='mon/'+row.dt?.slice(0,7);
        if(!months.has(path)||!/^[A-Za-z0-9_-]{1,150}$/.test(row.id))return fail('invalid_request','Invalid write target',{recordId:row.id});
        if(!byMonth.has(path))byMonth.set(path,{});
        byMonth.get(path)[row.id]={stringValue:JSON.stringify(row)};
      }
      const version=doc=>doc?{updateTime:doc.updateTime}:{exists:false};
      const writes=Array.from(byMonth,([path,fields])=>({
        update:{name:name(path),fields:{r:{mapValue:{fields}}}},
        updateMask:{fieldPaths:Object.keys(fields).map(id=>'r.`'+id+'`')},
        currentDocument:version(months.get(path)),
      }));
      for(const k of keys){
        const doc=head.get('kv/'+k),u=Math.max(now,Number(doc?.fields?.u?.integerValue??doc?.fields?.u?.doubleValue??0)+1);
        writes.push({update:{name:name('kv/'+k),fields:{j:{stringValue:JSON.stringify(out.kv[k])},u:{integerValue:String(u)}}},currentDocument:version(doc)});
      }
      const recordIds=out.rows.map(r=>r.id),messages=out.messages;
      writes.push({update:{name:name(receiptPath),fields:{json:{stringValue:JSON.stringify({status:'committed',hash,reference,recordIds,keys,messages})}}},currentDocument:{exists:false}});
      // 沒改到但讀過的文件也要版本相同（餘額由全部明細算出）
      for(const [path,doc] of months)if(doc&&!byMonth.has(path))writes.push({verify:name(path),currentDocument:version(doc)});
      for(const k of READ_KV)if(!keys.includes(k))writes.push({verify:name('kv/'+k),currentDocument:version(head.get('kv/'+k))});
      writes.push({verify:name('inbox/'+reference),currentDocument:{exists:false}});
      if(writes.length>MAX_WRITES)return fail('invalid_request','Too many documents for one commit',{writes:writes.length});

      await backup({reference,at:now,command,
        records:out.rows.map(r=>({id:r.id,month:r.dt.slice(0,7),before:originals.get('mon/'+r.dt.slice(0,7)+'/'+r.id)??null})),
        kv:Object.fromEntries(keys.map(k=>[k,head.get('kv/'+k)?.fields?.j?.stringValue??null]))});

      try{await rest(':commit',{writes})}
      catch(error){
        if(['ABORTED','FAILED_PRECONDITION','ALREADY_EXISTS'].includes(error.code)&&attempt<attempts)continue;
        if(error.code==='PERMISSION_DENIED')return fail('permission_denied','Firestore denied the operation');
        // 結果不明：回讀收據確認
        const after=(await getAll([receiptPath])).get(receiptPath);
        if(after)return done(JSON.parse(after.fields.json.stringValue));
        return fail('unconfirmed','Transaction outcome unknown; retry same reference only');
      }
      const check=await getAll([...byMonth.keys(),...keys.map(k=>'kv/'+k)]);
      const ok=out.rows.every(r=>rowsOf(check.get('mon/'+r.dt.slice(0,7)))[r.id]===JSON.stringify(r))
        &&keys.every(k=>check.get('kv/'+k)?.fields?.j?.stringValue===JSON.stringify(out.kv[k]));
      return ok?{status:'applied',verified:true,reference,recordIds,keys,messages}:fail('committed_unverified','Server readback differs');
    }
  }catch(error){
    return error.code==='PERMISSION_DENIED'?fail('permission_denied','Firestore denied the operation'):fail('write_failed',error.message);
  }
}

module.exports={appWrite,KINDS};
