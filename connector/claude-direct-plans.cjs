'use strict';
// Claude 直寫專用的規劃：轉帳、分期、投資買入、海外手續費、成組刪除與轉帳修改。
// 規則與 App（index.html）一致；只規劃要寫的記錄，不連線。ChatGPT 的路徑不經過這裡。
const {createPlan} = require('./v4-direct-core.cjs');

const TYPES=new Set(['支出','收入','手續費','折扣','利息','轉出','轉入']);
const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&new Date(v+'T00:00:00Z').toJSON()?.slice(0,10)===v;
const time=v=>typeof v==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(v);
const str=(v,n)=>v===undefined||typeof v==='string'&&v.length<=n;
const fail=(status,reason)=>({status,reason,verified:false});
const scaleOf=cur=>['TWD','JPY','KRW'].includes(cur)?1:100;
const money=(v,cur)=>Number.isFinite(v)&&v>0&&v<=1e9&&Math.abs(v*scaleOf(cur)-Math.round(v*scaleOf(cur)))<1e-6;
const parse=v=>typeof v==='string'?JSON.parse(v):v;

// 與機器人可寫的範圍相同：台灣時間當月前 1 個月到後 3 個月。
function writableMonths(now){
  const t=new Date(now+8*3600e3);
  return Array.from({length:5},(_,i)=>new Date(Date.UTC(t.getUTCFullYear(),t.getUTCMonth()+i-1,1)).toISOString().slice(0,7));
}
function addMonths(dt,n){
  const[y,m,d]=dt.split('-').map(Number);
  const last=new Date(Date.UTC(y,m+n,0));
  return last.toISOString().slice(0,8)+String(Math.min(d,last.getUTCDate())).padStart(2,'0');
}

async function freshRows(tx,rows){
  const writes=[];
  for(const row of rows){
    const month=row.dt.slice(0,7);
    if(Object.hasOwn(await tx.month(month),row.id))return fail('conflict','Record ID already exists');
    writes.push({month,row});
  }
  return {status:'planned',writes};
}

async function planTransfer(req,tx,accounts,now,source){
  const {date,time:tm,reference,from,to,amount,fee=0,name='',project=''}=req;
  const a=accounts.get(from),b=accounts.get(to);
  if(!day(date)||!time(tm)||!a||!b||a.arch||b.arch||from===to||!str(name,80)||!str(project,60)||!money(amount,a.cur))return fail('invalid_entry','Invalid transfer');
  // 同幣別兩側金額必須相同；換匯必須明確給收到的金額。
  const inAmount=req.toAmount??(a.cur===b.cur?amount:undefined);
  if(!money(inAmount,b.cur)||a.cur===b.cur&&inAmount!==amount)return fail('invalid_entry','Invalid received amount');
  if(fee!==0&&!money(fee,a.cur))return fail('invalid_entry','Invalid fee');
  const sub=b.grp==='信用卡'?'信用卡繳款':'轉帳',k='ib_'+reference;
  const base={c:'轉帳',s:sub,d:0,n:name,sh:'',dt:date,tm,p:project,ds:'',tg:source,w:'',k,g:'',u:now};
  return freshRows(tx,[
    {...base,id:k+'_out',a:from,t:'轉出',m:-amount,f:fee?-fee:0,o:now},
    {...base,id:k+'_in',a:to,t:'轉入',m:inAmount,f:0,o:now+1},
  ]);
}

/* 分期：直寫只寫可寫範圍內的期數，同一次提交再放一份收件匣 inst 指令。
   記錄 ID 用 App 的格式 ib_<指令ID>_i<期>，App 打開時略過已有的期數、補上其餘期數並建立分期規則，不會重複扣款。 */
async function planInstallment(req,tx,accounts,now,source){
  const {date,time:tm='00:00',reference,account,amount,count,start=1,name,category,subcategory,merchant='',project=''}=req;
  const acct=accounts.get(account),total=req.total??(Number.isFinite(amount)?amount*count:0),rate=req.rate??0;
  if(!day(date)||!time(tm)||!acct||acct.arch||!money(amount,acct.cur)||!Number.isInteger(count)||count<2||count>360||
     !Number.isInteger(start)||start<1||start>count||!name?.trim()||!str(name,80)||!str(merchant,60)||!str(project,60)||
     !Number.isFinite(total)||total<=0||!Number.isFinite(rate)||rate<0)return fail('invalid_entry','Invalid installment');
  const cats=await tx.categories();
  if(!cats?.exp?.some(c=>c.n===category&&(c.subs.length?c.subs.includes(subcategory):subcategory==='')))return fail('invalid_entry','Invalid category');
  const commandId=reference+'_inst',id='ib_'+commandId,months=new Set(writableMonths(now)),rows=[];
  for(let i=start;i<=count;i++){
    const dt=addMonths(date,i-start);
    if(!months.has(dt.slice(0,7)))continue;
    rows.push({id:id+'_i'+i,a:account,t:'支出',c:category,s:subcategory,m:-amount,f:0,d:0,n:name,sh:merchant,dt,tm,p:project,
      ds:name+'・第 '+i+'/'+count+' 期',tg:source,w:'',k:'',g:id,o:now+i,u:now});
  }
  const planned=await freshRows(tx,rows);
  if(planned.status!=='planned')return planned;
  return {...planned,command:{id:commandId,data:{kind:'inst',n:name,amt:amount,cnt:count,sno:start,dt:date,tm,tot:total,rate,a:account,c:category,s:subcategory,sh:merchant,p:project}}};
}

// 一般支出／收入：沿用共用規劃，再補上外幣、折扣、投資股數與海外手續費。
async function planEntry(req,tx,accounts,now,source){
  const cats=await tx.categories();
  if(!Array.isArray(req.items)||!req.items.length)return fail('invalid_entry','Invalid header');
  // 折扣品項（discount:true，金額填正數）另外記成「折扣」列；req.amount 是折後實付。
  const spend=req.items.filter(q=>!q?.discount),discounts=req.items.filter(q=>q?.discount);
  const off=discounts.reduce((s,q)=>s+(Number(q.amount)||0),0);
  if(discounts.length&&(req.kind!=='exp'||!spend.length||!discounts.every(q=>money(q.amount,req.currency)&&accounts.has(q.account||req.account)&&str(q.name,80))||
     off>spend.reduce((s,q)=>s+(Number(q?.amount)||0),0)))return fail('invalid_entry','Invalid discount');
  // 消費幣別與帳戶幣別不同：記錄保留原幣金額，加上 cu 與匯率 xr（1 原幣＝xr 帳戶幣）。
  const used=req.items.map(q=>accounts.get(q?.account||req.account));
  const foreign=used.some(a=>a&&a.cur!==req.currency);
  if(foreign&&!(Number.isFinite(req.fxRate)&&req.fxRate>0&&new Set(used.map(a=>a?.cur)).size===1))return fail('invalid_entry','A foreign currency entry needs fxRate and accounts of one currency');
  const view=foreign?new Map([...accounts].map(([id,a])=>[id,{...a,cur:req.currency}])):accounts;
  const scale=scaleOf(req.currency),amount=Math.round((req.amount+off)*scale)/scale;
  const plan=createPlan({...req,amount,items:spend,split:req.split===true||discounts.length>0},view,cats,now,source,true);
  if(plan.status!=='planned')return plan;
  for(const [i,q] of discounts.entries()){
    const first=plan.rows[0],n=spend.length+i;
    plan.rows.push({...first,id:'ib_'+req.reference+'_'+n,a:q.account||req.account,t:'折扣',c:'折扣',s:'折扣',m:q.amount,n:q.name||'折扣',o:now+n});
  }
  if(foreign)for(const r of plan.rows)Object.assign(r,{cu:req.currency,xr:req.fxRate});
  for(const [i,item] of spend.entries()){
    if(item.shares===undefined)continue;
    const row=plan.rows[i],n=row.n.trim(),code=/^(\d{4,6}[A-Z]?)(?![0-9])/.exec(n)?.[1]??/^([A-Z]{1,5}(?:\.[A-Z])?)(?![A-Za-z])/.exec(n)?.[1];
    const q=item.shares;
    if(req.kind!=='exp'||row.c!=='投資'||/股利|配息|出售|賣出|贖回|手續費|定存|期貨|虛擬|貴金屬/.test(row.s)||!code||
       !(q>0&&q<=1e9)||Math.abs(q*1e5-Math.round(q*1e5))>=1e-4||/^\d/.test(code)&&!Number.isInteger(q))return fail('invalid_entry','Invalid stock shares');
    Object.assign(row,{hsc:code,hsq:q,hsa:Math.abs(row.m)});
  }
  const fee=await overseasFee(req,plan.rows,tx,accounts,cats,now);
  if(fee)plan.rows.push(fee);
  return freshRows(tx,plan.rows);
}

// 與 App 的 osFeeRec 相同：overseas=true 一律加、false 不加、省略則信用卡＋海外店家清單自動判斷。
async function overseasFee(req,rows,tx,accounts,cats,now){
  if(req.kind!=='exp'||req.overseas===false||rows.some(r=>/^(跨國|海外)交易手續費$/.test(r.n)))return null;
  const spent=rows.filter(r=>r.t==='支出');
  let eligible=spent;
  if(req.overseas!==true){
    const shops=new Set((await tx.overseasShops()||[]).map(s=>String(s).trim().toLowerCase()));
    eligible=spent.filter(r=>accounts.get(r.a)?.grp==='信用卡'&&r.s!=='稅捐及規費'&&!/^關稅(?:$|[（(：:\s])/.test(r.n.trim())&&shops.has(r.sh.trim().toLowerCase()));
  }
  if(!eligible.length||!eligible.every(r=>r.a===eligible[0].a))return null;
  // 手續費用帳戶幣別計：原幣乘匯率，扣掉同帳戶的折扣。
  const base2=eligible.reduce((s,r)=>s+Math.abs(r.m)*(r.xr||1),0)-rows.filter(r=>r.t==='折扣'&&r.a===eligible[0].a).reduce((s,r)=>s+r.m*(r.xr||1),0);
  const amount=Math.round(base2*0.015);
  if(!(amount>0))return null;
  const first=eligible[0],group=first.g||'ib_'+req.reference+'_split';
  for(const r of rows)r.g=group;
  const personal=cats.exp.some(c=>c.n==='個人支出'&&c.subs.includes('手續費'));
  const {hsc,hsq,hsa,cu,xr,...base}=first;
  return {...base,id:'ib_'+req.reference+'_os',...(personal?{t:'支出',c:'個人支出',s:'手續費'}:{t:'手續費',c:'手續費',s:'手續費'}),
    m:-amount,f:0,d:0,sh:'',n:'海外交易手續費',o:now+rows.length,ds:'海外交易 1.5%（'+(first.n||first.s)+'）'};
}

// 用 ID＋日期、時間、帳戶、金額定位，再找出必須一起處理的記錄（轉帳兩側、同一天的多分項）。
async function findSet(target,tx){
  if(!target||!validId(target.id)||!day(target.dt)||!time(target.tm)||!money(target.amount,'USD'))return fail('invalid_edit','An exact record ID, date, time, account and amount are required');
  const month=target.dt.slice(0,7),all=Object.values(await tx.month(month)).map(parse).filter(r=>r&&!r.x);
  const row=all.find(r=>r.id===target.id);
  if(!row||row.dt!==target.dt||row.tm!==target.tm||row.a!==target.a||Math.abs(row.m)!==target.amount)return fail('no_match','Expected exactly one match');
  const set=row.k?all.filter(r=>r.k===row.k):row.g?all.filter(r=>r.g===row.g&&r.dt===row.dt):[row];
  if(set.some(r=>r.w||r.c==='呆帳'||!TYPES.has(r.t)||r.dt!==row.dt))return fail('unsupported','Linked or specialized records require their existing workflow');
  if(row.k&&(set.length!==2||set.filter(r=>r.t==='轉出').length!==1||set.filter(r=>r.t==='轉入').length!==1))return fail('unsupported','Transfer pair is incomplete');
  return {status:'matched',month,row,set};
}

async function planRemove(req,tx,now,source){
  const found=await findSet(req.target,tx);
  if(found.status!=='matched')return found;
  return {status:'planned',writes:found.set.map(r=>({month:found.month,row:{id:r.id,x:1,dt:r.dt,u:Math.max(now,(r.u||0)+1),ae:source}}))};
}

// 轉帳修改：兩側一起改金額（限同幣別）、日期、時間、名稱、專案。
async function planTransferEdit(req,found,tx,accounts,now,source){
  const c=req.changes??{},keys=Object.keys(c);
  const [out,into]=['轉出','轉入'].map(t=>found.set.find(r=>r.t===t));
  const cur=accounts.get(out.a)?.cur;
  if(!keys.length||!keys.every(k=>k==='m'?money(c.m,cur)&&cur===accounts.get(into.a)?.cur&&Math.abs(out.m)===Math.abs(into.m):
      k==='dt'?day(c.dt):k==='tm'?time(c.tm):(k==='n'||k==='p')&&str(c[k],60)))return fail('invalid_edit','Invalid changes');
  const writes=[];
  for(const r of found.set){
    const updated={...r,...c,...(c.m!==undefined?{m:Math.sign(r.m)*c.m}:{}),u:Math.max(now,(r.u||0)+2),ae:source};
    const month=updated.dt.slice(0,7);
    if(month!==found.month){
      if(Object.hasOwn(await tx.month(month),r.id))return fail('conflict','Destination ID exists');
      writes.push({month:found.month,row:{id:r.id,x:1,dt:r.dt,u:updated.u-1}});
    }
    writes.push({month,row:updated});
  }
  return {status:'planned',writes};
}

// 改分類、帳戶（限同幣別；同一組的記錄一起換帳戶）。可同時改名稱、商家、專案。
async function planReclassify(req,tx,accounts,now,source){
  const found=await findSet(req.target,tx);
  if(found.status!=='matched')return found;
  const c=req.changes,{row,set}=found,keys=Object.keys(c);
  if(row.k||!keys.every(k=>k==='c'||k==='s'?typeof c[k]==='string':k==='a'?accounts.has(c.a):k==='n'?str(c.n,80):(k==='sh'||k==='p')&&str(c[k],60)))return fail('invalid_edit','Invalid changes');
  if(c.a!==undefined){
    const from=accounts.get(row.a),to=accounts.get(c.a);
    if(to.arch||set.some(r=>r.a!==row.a)||!from||from.cur!==to.cur)return fail('unsupported','Account change needs an active account of the same currency');
  }
  let category={};
  if(c.c!==undefined||c.s!==undefined){
    const next={c:c.c??row.c,s:c.s??row.s},cats=await tx.categories();
    const list=row.t==='收入'?cats?.inc:row.t==='支出'?cats?.exp:null;
    if(row.hsc||row.hsq||row.c==='投資'||next.c==='投資'||!list?.some(x=>x.n===next.c&&(x.subs.length?x.subs.includes(next.s):next.s==='')))return fail('invalid_edit','Invalid category');
    category=next;
  }
  const rows=c.a!==undefined?set:[row];
  return {status:'planned',writes:rows.map(r=>({month:found.month,row:{...r,
    ...(r.id===row.id?{...c,...category}:{}),...(c.a!==undefined?{a:c.a}:{}),u:Math.max(now,(r.u||0)+2),ae:source}}))};
}

// 回傳 null 代表交給共用的單筆修改流程。
async function planClaude(req,tx,accounts,now,source='claude'){
  if(req.operation==='create'){
    if(req.kind==='transfer')return planTransfer(req,tx,accounts,now,source);
    if(req.kind==='installment')return planInstallment(req,tx,accounts,now,source);
    return planEntry(req,tx,accounts,now,source);
  }
  if(req.operation==='delete')return planRemove(req,tx,now,source);
  if(!day(req.target?.dt))return null;
  if(['a','c','s'].some(k=>req.changes?.[k]!==undefined))return planReclassify(req,tx,accounts,now,source);
  const row=parse((await tx.month(req.target.dt.slice(0,7)))[req.target.id]);
  if(!row?.k)return null;
  const found=await findSet(req.target,tx);
  return found.status==='matched'?planTransferEdit(req,found,tx,accounts,now,source):found;
}

module.exports={planClaude,writableMonths};
