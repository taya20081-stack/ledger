'use strict';

const {search} = require('../connector/v4-direct-core.cjs');
const project = 'money-app-54e0d';
const filters = ['query', 'name', 'item', 'merchant', 'project', 'account', 'category', 'time', 'end_time', 'amount'];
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

// 按月授權：機器人平時讀不到帳本。使用者在 App 通知面板「AI 讀取授權」選定月份與時效後，
// 才可讀該月份（Firestore 規則同樣限制，見 firebase/firestore.rules）。一次只查一個月。
const maxMonths = 1;
const grantBot = 'claude';

async function readLedger(args, env, request = globalThis.fetch, now = Date.now()) {
  const scope = dateScope(args);
  if (!scope) return {status:'date_range_required'};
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
  if ((query.time && !formats.time.test(query.time)) ||
      (query.end_time && (query.time?.length !== 5 || query.end_time.length !== 5 || !formats.time.test(query.end_time) || query.end_time < query.time))) {
    return {status:'invalid_search'};
  }
  const months = [];
  const last = scope.to.slice(0,7);
  for (let month=scope.from.slice(0,7);month<=last;) {
    if (months.length===maxMonths) return {status:'date_range_too_large',max_months:maxMonths};
    months.push(month);
    if (month===last) break;
    const next = new Date(month+'-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth()+1);
    month = next.toISOString().slice(0,7);
  }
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
  const [month] = months;
  const grantRequired = {status:'grant_required',month,
    message:'請使用者先在 App「通知」面板的「AI 讀取授權」授權 Claude 讀取 '+month+'，再重新查詢'};
  let grant;
  try { grant = await get('/ai_grants/'+grantBot, true); }
  catch (error) { if (error.message==='direct_read_denied') return grantRequired; throw error; }
  const expires = Date.parse(grant.expiresAt?.timestampValue ?? '');
  if (grant.month?.stringValue!==month || !(expires>now)) return grantRequired;
  const [catalog,document] = await Promise.all([get('/kv/botinfo'),get('/mon/'+month,true)]);
  const documents = [document];
  const accounts = new Map(JSON.parse(catalog.accts.stringValue).map(account=>[account.id,account]));
  const records = documents.flatMap(fields=>Object.values(fields.r?.mapValue?.fields??{}).map(field=>field.stringValue));
  const result = {status:'found',verified:true,...scope,...search(query,records,accounts)};
  // 讀取紀錄（給使用者在 App 查看）；失敗不影響查詢結果。
  try {
    const name = 'projects/'+project+'/databases/(default)/documents/users/'+owner+'/ai_reads/'+grantBot+'_'+now+'_'+Math.random().toString(36).slice(2,8);
    const response = await request('https://firestore.googleapis.com/v1/projects/'+project+'/databases/(default)/documents:commit',{
      method:'POST',
      headers:{authorization:'Bearer '+idToken,'content-type':'application/json'},
      body:JSON.stringify({writes:[{update:{name,fields:{bot:{stringValue:grantBot},month:{stringValue:month}}},
        currentDocument:{exists:false},updateTransforms:[{fieldPath:'at',setToServerValue:'REQUEST_TIME'}]}]}),
      signal:AbortSignal.timeout(8000),
    });
    result.read_logged = response.ok;
  } catch { result.read_logged = false; }
  return result;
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

module.exports={readLedger};
