// v4.0.0 development: server-side exact metadata/date edit planner.
// No credentials, network calls, or client-side authorization decisions.
'use strict';
const TYPES=new Set(['支出','收入','手續費','應收款項','應付款項']);
const recordId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(value);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
const time=x=>typeof x==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x);
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
function matchTarget(t,month,accountIds){
  const fail=(status,reason)=>({status,reason,verified:false});
  if(!t||!day(t.dt)||!time(t.tm)||!accountIds.has(t.a)||!Number.isFinite(t.amount)||t.amount<=0||
     (t.id!==undefined&&!recordId(t.id))||(t.t!==undefined&&!TYPES.has(t.t))||
     ['n','c','s'].some(key=>t[key]!==undefined&&(typeof t[key]!=='string'||t[key].length>80))||
     (!t.id&&(!TYPES.has(t.t)||!t.c||typeof t.s!=='string')))return fail('invalid_edit','Invalid target');
  const matches=[];
  for(const [id,value] of Object.entries(month||{})){
    if(t.id&&id!==t.id)continue;
    let r;try{r=typeof value==='string'?JSON.parse(value):value}catch{return fail('invalid_data','Malformed record')};
    if(!r||r.x||r.id!==id||!TYPES.has(r.t)||r.dt!==t.dt||r.tm!==t.tm||r.a!==t.a||Math.abs(r.m)!==t.amount)continue;
    if(['n','c','s','t'].some(k=>t[k]!==undefined&&(r[k]||'')!==t[k]))continue;
    if(!t.id&&t.n===undefined&&r.n)continue;
    matches.push(r);
  }
  if(matches.length!==1)return fail(matches.length?'multiple_matches':'no_match','Expected exactly one match');
  if(t.version!==undefined&&(matches[0].u||0)!==t.version)return fail('conflict','Record changed after search');
  return {status:'matched',row:matches[0]};
}
function recordedBuyShares(r,amount=Math.abs(r.m)){
  const stockCode=r.t==='支出'&&r.c==='投資'&&!/股利|配息|出售|賣出|贖回|手續費|定存|期貨|虛擬|貴金屬/.test(r.s||'')?
    /^(?:[0-9]{4,6}[A-Z]?(?![0-9])|[A-Z]{1,5}(?:\.[A-Z])?(?![A-Za-z]))/.exec((r.n||'').trim())?.[0]:null;
  if(!stockCode||r.hsc!==stockCode||!Number.isFinite(r.hsa)||r.hsa<=0||
     !Number.isFinite(r.hsq)||r.hsq<=0||r.hsq>1e9||Math.abs(r.hsq*1e5-Math.round(r.hsq*1e5))>=1e-4)return null;
  if(amount===r.hsa)return r.hsq;
  const scale=/^[0-9]/.test(stockCode)?1:1e5;
  return Math.round(amount/r.hsa*r.hsq*scale)/scale;
}

function planEdit({target,changes:c},month,accountIds,now=Date.now()){
  const fail=(status,reason)=>({status,reason,verified:false});
  const entries=Object.entries(c??{}),limits={n:80,sh:60,p:60};
  if(!entries.length||!entries.every(([k,v])=>k==='dt'?day(v):k==='tm'?time(v):k==='m'?
    Number.isFinite(v)&&v>0&&v<=1e9&&Math.abs(v*100-Math.round(v*100))<1e-5:
    own(limits,k)&&typeof v==='string'&&v.length<=limits[k]))return fail('invalid_edit','Invalid changes');
  const match=matchTarget(target,month,accountIds);
  if(match.status!=='matched')return match;
  const r=match.row;
  const occurrence=/^(.+_[0-9]+)_[0-9]+$/.exec(r.id)?.[1];
  const recurringGroup=occurrence&&r.g===occurrence+'_g';
  const amountEdit=own(c,'m');
  if(r.k||r.g&&entries.some(([k])=>!own(limits,k)&&k!=='m'))return fail('invalid_edit','Paired or grouped date changes require group operation');
  if(amountEdit){
    if(!['支出','收入'].includes(r.t)||r.f||r.d||r.c==='呆帳'||r.g&&!recurringGroup||
      occurrence&&(own(c,'dt')||own(c,'tm')))return fail('unsupported','Linked or specialized amount edit requires existing workflow');
    if(r.c==='投資'||r.hsc||r.hsq||r.hsa){
      const shares=recordedBuyShares(r,c.m);
      if(shares===null||!Number.isFinite(shares)||shares>1e9||own(c,'n')||own(c,'dt')||own(c,'tm')){
        return fail('unsupported','Stock amount edits require a recorded purchase basis and an unchanged identity');
      }
    }
  }
  const updated={...r,...c,...(amountEdit?{m:Math.sign(r.m)*c.m}:{}),u:Math.max(now,(r.u||0)+2)};
  const oldMonth=r.dt.slice(0,7),newMonth=updated.dt.slice(0,7);
  return {status:'planned',verified:false,recordId:r.id,oldMonth,newMonth,updated,
    tombstone:oldMonth===newMonth?null:{id:r.id,x:1,dt:r.dt,u:updated.u-1}};
}
function planDelete({target},month,accountIds,now=Date.now()){
  if(!recordId(target?.id))return {status:'invalid_edit',reason:'An exact record ID is required',verified:false};
  const match=matchTarget(target,month,accountIds);
  if(match.status!=='matched')return match;
  const r=match.row;
  if(r.k||r.g||r.w||r.hsc||r.hsq||r.hsa||
     !['支出','收入'].includes(r.t)||['投資','呆帳'].includes(r.c)){
    return {status:'unsupported',reason:'Linked or specialized records require their existing workflow',verified:false};
  }
  return {status:'planned',month:r.dt.slice(0,7),row:{id:r.id,x:1,dt:r.dt,u:Math.max(now,(r.u||0)+1)}};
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
if(typeof module!=='undefined')module.exports={planEdit,planDelete,verifyEdit,recordedBuyShares};
