'use strict';
// Claude 直接寫帳本：不必開 App。從標準輸入讀一份 JSON 請求，寫完回讀確認後才回 applied。
// 支援：支出／收入（含投資股數、海外手續費）、轉帳與換匯、分期、單筆／成組刪除、單筆與轉帳修改。
// operation:'app'＋command（收件匣指令格式）：週期、餘額調整、持股、黃金、改名、範圍外舊紀錄，
// 在背景 Chrome 執行 App 本身的邏輯後直接寫入，寫入前備份原值到 LEDGER_BACKUP_DIR。
// reference 由呼叫端產生（claude_ 加 36 個十六進位字元）；結果不明時用同一個 reference 重跑，不會重複記帳。
const {mkdirSync,writeFileSync,readFileSync,existsSync} = require('node:fs');
const path = require('node:path');
const {appWrite} = require('../connector/claude-app-write.cjs');
const {execute} = require('../connector/v4-direct-core.cjs');
const {createRestStore} = require('../connector/v4-firestore-adapter.cjs');
const {signIn} = require('./claude-ledger-search.cjs');

function saveBackup(env) {
  const dir = env.LEDGER_BACKUP_DIR || (existsSync('/mnt/project-files/') ? '/mnt/project-files/ledger-backup' : path.join(require('node:os').homedir(),'ledger-backup'));
  return data => {
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(dir,data.reference+'-'+data.at+'.json'),JSON.stringify(data),{mode:0o600});
  };
}

function latestRates() {
  try {
    const d = JSON.parse(readFileSync(path.join(__dirname,'..','rates.json'),'utf8')).d;
    return d[Object.keys(d).sort().pop()];
  } catch { return undefined; }
}

async function writeLedger(req, env, request = globalThis.fetch, now = Date.now()) {
  if (!/^claude_[0-9a-f]{36}$/.test(req?.reference ?? '')) {
    return {status:'invalid_request',reason:'reference must be claude_ followed by 36 hex characters',verified:false};
  }
  const session = await signIn(env,request);
  if (session.status) return {...session,verified:false};
  if (req.operation === 'app') {
    return appWrite(req,{owner:session.owner,idToken:session.idToken,fetch:request,now,backup:saveBackup(env),rates:latestRates()});
  }
  const store = createRestStore({owner:session.owner,idToken:session.idToken,fetch:request});
  return execute(store,session.owner,req,{now,source:'claude'});
}

async function main() {
  const buffers=[];
  for await (const chunk of process.stdin) buffers.push(chunk);
  const result=await writeLedger(JSON.parse(Buffer.concat(buffers).toString()),process.env);
  process.stdout.write(JSON.stringify(result)+'\n');
  if(result.status!=='applied')process.exitCode=1;
}

if (require.main===module)main().catch(()=>{
  process.stdout.write(JSON.stringify({status:'write_failed',verified:false})+'\n');
  process.exitCode=1;
});

module.exports={writeLedger};
