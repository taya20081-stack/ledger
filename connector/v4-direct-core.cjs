'use strict';
// Server-only orchestration. Store adapter must enforce authenticated owner isolation.
// Do not expose this module directly as an endpoint.
const {planEdit,planDelete}=require('./v4-edit-core.cjs');
const {createHash}=require('node:crypto');
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const digest=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
const time=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const str=(v,n)=>typeof v==='string'&&v.length<=n;
const fail=(status,reason)=>({status,reason,verified:false});
function createPlan(req,accounts,cats,now,source='chatgpt',extended=source==='claude'){
 const {kind,date,time:tm,reference,currency,items}=req;
 if(!['exp','inc'].includes(kind)||!day(date)||!time(tm)||!validId(reference)||!Array.isArray(items)||!items.length||items.length>150)return fail('invalid_entry','Invalid header');
 const scale=currency==='TWD'?1:100;
 const units=v=>Number.isFinite(v)&&v>0&&Number.isSafeInteger(Math.round(v*scale))&&Math.abs(v*scale-Math.round(v*scale))<1e-6?Math.round(v*scale):null;
 const total=units(req.amount);
 if(total===null)return fail('invalid_entry','Invalid total');
 const id='ib_'+reference,split=items.length>1||req.split===true;
 let sum=0;const rows=[];
 for(const [i,q] of items.entries()){
  if(!q||typeof q!=='object')return fail('invalid_entry','Invalid item');
  const account=accounts.get(q.account||req.account),u=units(q.amount);
  if(!account||account.arch||account.cur!==currency||u===null||!str(q.name,80)||!q.name.trim()||!str(q.merchant??req.merchant??'',60)||!str(q.project??req.project??'',60)||!cats?.[kind]?.some(c=>c.n===q.category&&Array.isArray(c.subs)&&(c.subs.length?c.subs.includes(q.subcategory):q.subcategory==='')))return fail('invalid_entry','Invalid item or unsupported currency');
  if(kind==='exp'&&q.category==='投資'&&!extended)return fail('unsupported','Investment records require existing stock logic');
  sum+=u;
  rows.push({id:split?id+'_'+i:id,a:account.id,t:kind==='exp'?'支出':'收入',c:q.category,s:q.subcategory,m:(kind==='exp'?-1:1)*u/scale,f:0,d:0,n:q.name,sh:q.merchant??req.merchant??'',dt:date,tm,p:q.project??req.project??'',ds:'',tg:source,w:'',k:'',g:split?id+'_split':'',o:now+i,u:now,...(split?{rv:1,inv:req.invoice||''}:{})});
 }
 if(sum!==total)return fail('invalid_entry','Item total mismatch');
 return {status:'planned',rows,month:date.slice(0,7)};
}
// extended：轉帳、分期、投資、外幣、折扣等完整記帳能力（claude-direct-plans.cjs）。
// Claude 預設開啟；ChatGPT 後端要傳 extended:true 才啟用，沒傳就維持原行為。
async function execute(store,owner,req,{attempts=3,now=Date.now(),source='chatgpt',extended=source==='claude'}={}){
 if(!validId(owner)||!validId(req?.reference)||!['create','edit','delete'].includes(req.operation))return fail('invalid_request','Invalid request');
 const hash=digest(req);
 let receipt;
 for(let i=0;i<Math.max(1,Math.min(3,attempts));i++){
  try{
   receipt=await store.transaction(owner,async tx=>{
    const previous=await tx.receipt(req.reference);
    if(previous)return previous.hash===hash?previous:fail('conflict','Reference payload changed');
    if(await tx.legacyExists(req.reference))return fail('conflict','Legacy command exists; reconcile first');
    const accounts=await tx.accounts();
    let plan,writes,command;
    // Claude 的轉帳、分期、投資、海外手續費、成組刪除另行規劃（claude-direct-plans.cjs）。
    const own=extended?await require('./claude-direct-plans.cjs').planClaude(req,tx,accounts,now,source):null;
    if(own){
     if(own.status!=='planned')return own;
     ({writes,command}=own);
    }else if(req.operation==='create'){
     plan=createPlan(req,accounts,await tx.categories(),now,source);
     if(plan.status!=='planned')return plan;
     const month=await tx.month(plan.month);
     if(plan.rows.some(r=>Object.hasOwn(month,r.id)))return fail('conflict','Record ID already exists');
     writes=plan.rows.map(row=>({month:plan.month,row}));
    }else if(req.operation==='delete'){
     if(!day(req.target?.dt))return fail('invalid_edit','Invalid date');
     const before=await tx.month(req.target.dt.slice(0,7));
     plan=planDelete(req,before,new Set(accounts.keys()),now);
     if(plan.status!=='planned')return plan;
     writes=[{month:plan.month,row:plan.row}];
    }else{
     if(!day(req.target?.dt))return fail('invalid_edit','Invalid date');
     const before=await tx.month(req.target.dt.slice(0,7));
     plan=planEdit(req,before,new Set(accounts.keys()),now);
     if(plan.status!=='planned')return plan;
     if(plan.tombstone){
      const dest=await tx.month(plan.newMonth);
      if(Object.hasOwn(dest,plan.recordId))return fail('conflict','Destination ID exists');
     }
     if(extended)plan.updated.ae=source;
     writes=[...(plan.tombstone?[{month:plan.oldMonth,row:plan.tombstone}]:[]),{month:plan.newMonth,row:plan.updated}];
    }
    const result={status:'committed',hash,reference:req.reference,writes,...(command?{command:command.id}:{})};
    await tx.write(writes,result,command);
    return result;
   });
   break;
  }catch(e){if(e?.code==='PERMISSION_DENIED')return {
   ...fail('permission_denied','Firestore denied the operation'),reference:req.reference,
   ...(e.stage?{stage:e.stage}:{}),
  };if(!store.isTransient(e))break;}
 }
 if(!receipt)return {...fail('unconfirmed','Transaction outcome unknown; retry same reference only'),reference:req.reference};
 if(receipt.status!=='committed')return receipt;
 try{
  for(const w of receipt.writes){const month=await store.readMonth(owner,w.month);let actual=month[w.row.id];if(typeof actual==='string')actual=JSON.parse(actual);if(!actual||digest(actual)!==digest(w.row))return fail('committed_unverified','Record readback differs');}
  return {status:'applied',verified:true,reference:req.reference,recordIds:receipt.writes.filter(w=>req.operation==='delete'||!w.row.x).map(w=>w.row.id)};
 }catch(error){return {...fail('committed_unverified','Server readback failed'),reference:req.reference,...(error.stage?{stage:error.stage}:{})};}
}
function search(q,records,accounts){
 const norm=v=>String(v??'').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu,'');
 const fields={name:r=>r.n,item:r=>r.n,merchant:r=>r.sh,account:r=>accounts.get(r.a)?.name,project:r=>r.p,category:r=>[r.c,r.s].join(' '),query:r=>[r.n,r.gn,r.sh,r.p,r.c,r.s,accounts.get(r.a)?.name].join(' ')};
 const filters=Object.entries(fields).filter(([k])=>q[k]);
 // 發票號碼：比對 inv 欄位與 App 掃 QR 的 tg「inv:號碼」，忽略大小寫與連字號，完全相符才算
 const invKey=v=>String(v??'').toUpperCase().replace(/[^A-Z0-9]/g,'');
 const invOf=r=>invKey(r.inv)||(typeof r.tg==='string'&&r.tg.startsWith('inv:')?invKey(r.tg.slice(4)):'');
 if(q.invoice)filters.push(['invoice',r=>invOf(r)===invKey(q.invoice)?q.invoice:'\u0000']);
 const latest=new Map();
 for(const value of records){
  const row=typeof value==='string'?JSON.parse(value):value;
  if(!row||typeof row.id!=='string')continue;
  const previous=latest.get(row.id);
  if(!previous||(row.u||0)>(previous.u||0)||((row.u||0)===(previous.u||0)&&row.x))latest.set(row.id,row);
 }
 const matches=[...latest.values()].filter(r=>!r.x&&day(r.dt)&&time(r.tm)&&(!q.date||r.dt===q.date)&&(!q.from||r.dt>=q.from)&&(!q.to||r.dt<=q.to)&&(!q.time||(q.end_time?r.tm>=q.time&&r.tm<=q.end_time:r.tm.startsWith(q.time)))&&(q.amount===undefined||Math.abs(r.m)===q.amount)&&filters.every(([k,get])=>norm(get(r)).includes(norm(q[k]))));
 matches.sort((a,b)=>(b.dt+' '+b.tm).localeCompare(a.dt+' '+a.tm)||a.id.localeCompare(b.id));
 return {total:matches.length,rows:matches.slice(0,5).map(r=>({record_id:r.id,date:r.dt,time:r.tm,name:r.n||'',merchant:r.sh||'',project:r.p||'',account:accounts.get(r.a)?.name||'',category:r.c,subcategory:r.s,amount:Math.abs(r.m),currency:r.cu||accounts.get(r.a)?.cur,type:r.t,...(invOf(r)?{invoice:invOf(r)}:{}),...(r.g?{group:r.g}:{})}))};
}
module.exports={createPlan,execute,search};
