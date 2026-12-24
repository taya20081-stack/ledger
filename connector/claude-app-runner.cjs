'use strict';
// 在背景的 Chrome 裡執行 App 本身（index.html）的收件匣邏輯，讓「原本要開 App」的指令不必開 App。
// 不連任何網路：雲端資料由呼叫端傳入，只回傳 App 原本要上傳的記錄與設定。用 Chrome DevTools 協定，不需額外套件。
const {spawn}=require('node:child_process');
const {mkdtempSync,readFileSync,rmSync,existsSync}=require('node:fs');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');

const sleep=ms=>new Promise(r=>setTimeout(r,ms));

async function openPage(chrome){
  const profile=mkdtempSync(path.join(tmpdir(),'ledger-run-'));
  const child=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--host-resolver-rules=MAP * ~NOTFOUND','--no-first-run','about:blank'],
    {stdio:'ignore',detached:true,env:{...process.env,TZ:'Asia/Taipei'}});
  let socket;
  const close=async()=>{
    socket?.close();
    const exited=new Promise(r=>child.once('exit',r));
    // 連同 Chrome 的子行程一起結束；暫存資料夾刪不掉不影響結果
    if(child.exitCode===null){try{process.kill(-child.pid,'SIGKILL')}catch(e){child.kill('SIGKILL')}await exited}
    try{rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100})}catch(e){}
  };
  try{
    const portFile=path.join(profile,'DevToolsActivePort');
    for(let i=0;i<200&&!(existsSync(portFile)&&readFileSync(portFile,'utf8').includes('\n'));i++)await sleep(50);
    const port=readFileSync(portFile,'utf8').split('\n')[0];
    const target=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');
    socket=new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res,rej)=>{socket.onopen=res;socket.onerror=rej});
    let seq=0;const waiting=new Map();
    socket.onmessage=e=>{const m=JSON.parse(e.data);waiting.get(m.id)?.(m);waiting.delete(m.id)};
    const send=(method,params)=>new Promise(res=>{const id=++seq;waiting.set(id,res);socket.send(JSON.stringify({id,method,params}))});
    const evaluate=async expression=>{
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      if(r.error||r.result.exceptionDetails)throw new Error('App 執行失敗：'+(r.result?.exceptionDetails?.exception?.description||r.error?.message));
      return r.result.result.value;
    };
    await send('Page.navigate',{url:pathToFileURL(path.join(__dirname,'..','index.html')).href});
    for(let i=0;;i++){
      if(await evaluate("typeof S==='object'&&S.ready===true").catch(()=>false))break;
      if(i>200)throw new Error('App 載入逾時');
      await sleep(50);
    }
    // 等開機的延遲工作（分組修正、持股同步，1.5 秒）跑完，才放入雲端資料
    await sleep(2000);
    return {evaluate,close};
  }catch(e){await close();throw e}
}

// 在頁面內執行的部分
async function inPage({recs,kv,rates,command,reference}){
  S.recs=recs;S.byId=new Map(recs.map(r=>[r.id,r]));
  for(const k of ['accts','cats','budgets','rules','tpls','sellers'])if(kv[k])S[k]=kv[k];
  if(kv.settings)S.settings={...S.settings,...kv.settings};
  if(rates)S.rates.r={...S.rates.r,...rates};
  ensureCats();recompute();
  const rows=new Map(),changed=new Set(),messages=[],defaults=structuredClone(S.settings);
  toast=m=>{messages.push(String(m))};
  cloudBackup=async()=>true; // 直寫工具在寫入前自己備份原值
  Cloud.user={uid:'runner'};Cloud.decided=true;
  Cloud.pushRecs=list=>{for(const r of list)rows.set(r.dt.slice(0,7)+'/'+r.id,JSON.parse(JSON.stringify(r)))};
  Cloud.pushKV=k=>{changed.add(k)};
  Cloud.markSum=Cloud.track=()=>{};
  actSource='claude';
  let result;
  try{result=await executeInbox([{id:reference,ref:{id:reference,path:'users/runner/inbox/'+reference},data:()=>command}])}
  finally{actSource=''}
  await new Promise(r=>setTimeout(r,200));
  const out={};
  for(const k of changed){
    if(k!=='settings'){out[k]=S[k];continue}
    // 只回寫這次真的變動的欄位，不把本機預設值混進雲端設定
    const next={...(kv.settings||{})};
    for(const key of new Set([...Object.keys(defaults),...Object.keys(S.settings)])){
      if(LOCAL_SETTINGS.includes(key)||JSON.stringify(S.settings[key])===JSON.stringify(defaults[key]))continue;
      if(S.settings[key]===undefined)delete next[key];else next[key]=S.settings[key];
    }
    out.settings=next;
  }
  return {status:result,rows:[...rows.values()],kv:out,messages};
}

// command 就是原本要放進收件匣的指令。回傳 {status:'applied'|原因, rows, kv, messages}
async function runApp({recs,kv,rates,command,reference},{chrome=process.env.LEDGER_CHROMIUM||'/usr/bin/google-chrome'}={}){
  const page=await openPage(chrome);
  try{return await page.evaluate('('+inPage+')('+JSON.stringify({recs,kv,rates,command,reference})+')')}
  finally{await page.close()}
}

module.exports={runApp};
