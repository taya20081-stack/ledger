// v4.0.0 development: server-side exact metadata/date edit planner.
// No credentials, network calls, or client-side authorization decisions.
'use strict';
const TYPES=new Set(['支出','收入','手續費','應收款項','應付款項']);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const time=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function planEdit({target:t,changes:c},month,accountIds,now=Date.now()){
  const fail=(status,reason)=>({status,reason,verified:false});
  if(!t||!c||!day(t.dt)||!time(t.tm)||!accountIds.has(t.a)||!Number.isFinite(t.amount)||t.amount<=0||
     (own(t,'id')&&(typeof t.id!=='string'||!t.id))||
     (!t.id&&(!TYPES.has(t.t)||!t.c||typeof t.s!=='string'||typeof t.n!=='string')))return fail('invalid_edit','Invalid target');
  const entries=Object.entries(c),limits={n:80,sh:60,p:60};
  if(!entries.length||!entries.every(([k,v])=>k==='dt'?day(v):k==='tm'?time(v):own(limits,k)&&typeof v==='string'&&v.length<=limits[k]))return fail('invalid_edit','Invalid changes');
  const matches=[];
  for(const [id,value] of Object.entries(month||{})){
    if(t.id&&id!==t.id)continue;
    let r;try{r=typeof value==='string'?JSON.parse(value):value}catch{return fail('invalid_data','Malformed record')};
    if(!r||r.x||r.id!==id||!TYPES.has(r.t)||r.dt!==t.dt||r.tm!==t.tm||r.a!==t.a||Math.abs(r.m)!==t.amount)continue;
    if(['n','c','s','t'].some(k=>own(t,k)&&(r[k]||'')!==t[k]))continue;
    matches.push(r);
  }
  if(matches.length!==1)return fail(matches.length?'multiple_matches':'no_match','Expected exactly one match');
  const r=matches[0];
  if(r.k||r.g&&entries.some(([k])=>!['n','sh','p'].includes(k)))return fail('invalid_edit','Paired or grouped date changes require group operation');
  const updated={...r,...c,u:Math.max(now,(r.u||0)+2)};
  const oldMonth=r.dt.slice(0,7),newMonth=updated.dt.slice(0,7);
  return {status:'planned',verified:false,recordId:r.id,oldMonth,newMonth,updated,
    tombstone:oldMonth===newMonth?null:{id:r.id,x:1,dt:r.dt,u:updated.u-1}};
}
function verifyEdit(plan,stored,oldStored){
  if(plan.status!=='planned')return false;
  try{
    const read=x=>typeof x==='string'?JSON.parse(x):x;
    const actual=read(stored);
    if(!actual||Object.keys(plan.updated).some(k=>JSON.stringify(actual[k])!==JSON.stringify(plan.updated[k])))return false;
    if(plan.tombstone){const old=read(oldStored);if(!old||old.id!==plan.recordId||old.x!==1||old.u!==plan.tombstone.u)return false;}
    return true;
  }catch{return false}
}
if(typeof module!=='undefined')module.exports={planEdit,verifyEdit};
