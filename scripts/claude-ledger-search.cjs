'use strict';

const {search} = require('../connector/v4-direct-core.cjs');
const project = 'money-app-54e0d';
const filters = ['query', 'name', 'item', 'merchant', 'project', 'account', 'category', 'time', 'end_time', 'amount', 'invoice'];
const formats = {
  month: /^\d{4}-(0[1-9]|1[0-2])$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  time: /^(?:[01]\d|2[0-3])(?::[0-5]\d)?$/,
};

function validDay(value) {
  if (typeof value !== 'string' || !formats.date.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === value;
}

function dateScope(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).some(key => !['date','month','from','to',...filters].includes(key))) return null;
  if (args.date !== undefined) {
    if (!validDay(args.date) || ['month','from','to'].some(key => args[key] !== undefined)) return null;
    return {from:args.date,to:args.date};
  }
  if (args.month !== undefined) {
    if (typeof args.month !== 'string' || !formats.month.test(args.month) ||
        args.from !== undefined || args.to !== undefined) return null;
    const end = new Date(args.month + '-01T00:00:00Z');
    end.setUTCMonth(end.getUTCMonth()+1,0);
    return {from:args.month+'-01',to:end.toISOString().slice(0,10)};
  }
  if (!validDay(args.from) || !validDay(args.to) || args.from > args.to) return null;
  return {from:args.from,to:args.to};
}

// 機器人可隨時讀取台灣時間「當月 M 前 1 個月到後 3 個月」（M-1 ~ M+3，共 5 個月），範圍外不可讀，不需 App 授權。
// Firestore 規則同樣限制（見 firebase/firestore.rules）。
const maxMonths = 5;
function readableMonths(now) {
  const taipei = new Date(now + 8*3600e3);
  return Array.from({length:5},(_,index)=>{
    const d = new Date(Date.UTC(taipei.getUTCFullYear(), taipei.getUTCMonth() + index - 1, 1));
    return d.toISOString().slice(0,7);
  });
}

// App 寫在 kv/botinfo 的回條欄位（inboxDone／inboxRejected），新的在前。
const receipts = field => Object.values(field?.mapValue?.fields??{}).map(v=>JSON.parse(v.stringValue)).sort((a,b)=>b.at-a.at);

// 用環境變數裡的既有機器人身分登入；寫帳本工具（claude-ledger-write.cjs）共用。
async function signIn(env, request = globalThis.fetch) {
  const {LEDGER_OWNER_UID:owner,FIREBASE_BOT_UID:bot} = env;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(owner??'') || !bot || bot===owner) return {status:'missing_bot_configuration'};
  let idToken = env.FIREBASE_ID_TOKEN;
  if (!idToken) {
    const {FIREBASE_API_KEY:key,FIREBASE_EMAIL:email,FIREBASE_PASSWORD:password} = env;
    if (!key || !email || !password) return {status:'missing_bot_configuration'};
    const response = await request('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key='+encodeURIComponent(key),{
      method:'POST',
      headers:{'content-type':'application/json',referer:'https://taya20081-stack.github.io/ledger/'},
      body:JSON.stringify({email,password,returnSecureToken:true}),
      signal:AbortSignal.timeout(8000),
    });
    if (!response.ok) return {status:'firebase_auth_failed'};
    const identity = await response.json();
    if (identity.localId!==bot) return {status:'unexpected_firebase_identity'};
    idToken = identity.idToken;
  }
  if (typeof idToken !== 'string' || !idToken) return {status:'firebase_auth_failed'};
  const claims = JSON.parse(Buffer.from(idToken.split('.')[1],'base64url').toString());
  // Firestore validates the signature. Enforce the configured bot UID before submitting any read.
  if (claims.sub!==bot || claims.aud!==project) return {status:'unexpected_firebase_identity'};
  return {owner,idToken};
}

async function readLedger(args, env, request = globalThis.fetch, now = Date.now()) {
  // 分類清單模式：{"catalog":true}。讀 kv/botinfo（App 同步的支出／收入分類與子類別、帳戶），不需日期、不受月份視窗限制。
  const catalogOnly = args && typeof args === 'object' && !Array.isArray(args) && args.catalog === true &&
    Object.keys(args).length === 1;
  const scope = catalogOnly ? null : dateScope(args);
  if (!catalogOnly && !scope) return {status:'date_range_required'};
  const query = {...scope};
  for (const key of filters) {
    const value = args[key];
    if (value === undefined) continue;
    if (key === 'amount' ? !Number.isFinite(value) || value < 0 :
        typeof value !== 'string' || value.length > 80 || !value.normalize('NFKC').replace(/[\s\p{P}]+/gu,'')) {
      return {status:'invalid_search'};
    }
    query[key] = value;
  }
  if (query.invoice !== undefined && !/^[A-Za-z]{2}-?\d{8}$/.test(query.invoice)) return {status:'invalid_search'};
  if ((query.time && !formats.time.test(query.time)) ||
      (query.end_time && (query.time?.length !== 5 || query.end_time.length !== 5 || !formats.time.test(query.end_time) || query.end_time < query.time))) {
    return {status:'invalid_search'};
  }
  const months = [];
  const last = catalogOnly ? '' : scope.to.slice(0,7);
  for (let month=catalogOnly?'':scope.from.slice(0,7);!catalogOnly&&month<=last;) {
    if (months.length===maxMonths) return {status:'date_range_too_large',max_months:maxMonths};
    months.push(month);
    if (month===last) break;
    const next = new Date(month+'-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth()+1);
    month = next.toISOString().slice(0,7);
  }
  const allowed = readableMonths(now);
  if (months.some(month => !allowed.includes(month))) return {status:'date_out_of_window',allowed_months:[allowed[0],allowed[4]]};
  const session = await signIn(env,request);
  if (session.status) return session;
  const {owner,idToken} = session;
  const root = 'https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents/users/'+owner;
  async function get(path, allowMissing=false) {
    const response = await request(root+path,{
      headers:{authorization:'Bearer '+idToken},
      signal:AbortSignal.timeout(8000),
    });
    if (allowMissing&&response.status===404) return {};
    if (!response.ok) throw new Error(response.status===403?'direct_read_denied':'firebase_request_failed');
    return (await response.json()).fields??{};
  }
  const [catalog,...documents] = await Promise.all([get('/kv/botinfo'),...months.map(month=>get('/mon/'+month,true))]);
  if (catalogOnly) {
    const cats = JSON.parse(catalog.cats?.stringValue??'{}');
    // app：App 最後一次看收件匣的版本、時間與尚未完成的指令（不在 pending 且 at 晚於送出時間＝已處理）。
    return {status:'found',verified:true,app:JSON.parse(catalog.inbox?.stringValue??'null'),
      done:receipts(catalog.inboxDone),rejected:receipts(catalog.inboxRejected).slice(0,20),catalog:{
      expense:cats.exp??[],income:cats.inc??[],
      accounts:JSON.parse(catalog.accts?.stringValue??'[]'),
      projects:JSON.parse(catalog.projs?.stringValue??'[]'),
    }};
  }
  const accounts = new Map(JSON.parse(catalog.accts.stringValue).map(account=>[account.id,account]));
  const records = documents.flatMap(fields=>Object.values(fields.r?.mapValue?.fields??{}).map(field=>field.stringValue));
  return {status:'found',verified:true,...scope,...search(query,records,accounts)};
}

async function main() {
  const buffers=[];
  for await (const chunk of process.stdin) buffers.push(chunk);
  const query=JSON.parse(Buffer.concat(buffers).toString());
  const result=await readLedger(query,process.env);
  process.stdout.write(JSON.stringify(result)+'\n');
  if(result.status!=='found')process.exitCode=1;
}

if (require.main===module)main().catch(error=>{
  const status=['direct_read_denied','firebase_request_failed'].includes(error.message)?error.message:'search_failed';
  process.stdout.write(JSON.stringify({status})+'\n');
  process.exitCode=1;
});

module.exports={readLedger,signIn};
