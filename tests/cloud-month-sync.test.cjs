const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const start = html.indexOf('const MCOL='), end = html.indexOf('\n}', start);
assert.ok(start > 0 && end > start);
const appCode = html.slice(start, end + 2);
const flush = async () => { await new Promise(resolve => setImmediate(resolve)); };
function deferred() {
  let resolve, reject;
  const promise = new Promise((a,b) => { resolve=a; reject=b; });
  return {promise, resolve, reject};
}
const rec = (id,u=1,props={}) => ({id,u,dt:'2026-12-03',...props});
const doc = (records,pending=false,legacy=false) => ({
  metadata:{hasPendingWrites:pending},
  data:()=>({r:Object.fromEntries(records.map(r=>[r.id,legacy?r:JSON.stringify(r)]))})
});
function fixture(local=[], choices={}) {
  const phase=deferred(), events=[], errors=[], uploads=[], options=[];
  const S={recs:[...local],byId:new Map(local.map(r=>[r.id,r])),kvu:{},settings:{}}, D={live:[...local]};
  let reads=0, sync=null;
  const recentReads=[]; const recent=new Map();
  const base={collection(name) {
    if(name==='mon')return {
      onSnapshot(opts,f){assert.equal(opts.includeMetadataChanges,true);sync=f;return ()=>{}},
      doc(month){return {get(opts){
        assert.equal(opts.source,'server');recentReads.push(month);
        const phase=deferred();recent.set(month,phase);return phase.promise;
      }}}
    };
    if(name==='months')return {get(opts){assert.equal(opts.source,'server');reads++;return phase.promise}};
    if(name==='kv')return {doc(){return {set(){return Promise.resolve()}}},get(){return Promise.resolve([])}};
    throw new Error(name);
  }};
  const applyRemoteRecs=async(list,bulk)=>{
    if(choices.persist)await choices.persist(list);
    if(!bulk)bulk=undefined;
    events.push({ids:Array.from(list,x=>x.id),bulk});
    for(const r of list)if((S.byId.get(r.id)?.u??-1)<(r.u||0))S.byId.set(r.id,r);
    S.recs=[...S.byId.values()];
    return list.length;
  };
  const replaceFromCloud=async(rows,snap,current)=>{
    await choices.clear?.promise;
    if(!current())return null;
    const batch=rows(); S.recs=[];S.byId.clear();
    await applyRemoteRecs(batch,true);
    return batch;
  };
  const timers=[];
  const context={setTimeout:f=>{timers.push(f);return f},clearTimeout:f=>{const i=timers.indexOf(f);if(i>=0)timers.splice(i,1)},replaceFromCloud,navigator:{onLine:true},S,D,Date,Map,Set,Promise,TODAY:()=> '2026-12-03',SYNC_KV:[],applyRemoteRecs,refreshCloudUI(){},scheduleRender(){},
    $:()=>null,askSyncMode:(localN,cloudN)=>{options.push([localN,cloudN]);return choices.pick.promise},
    recompute(){D.live=S.recs.filter(r=>!r.x)},render(){},bkAutoSoon(){},toast(){},botInfo(){return {}},
    showBusy(){},hideBusy(){},defaultCats(){return {}}, DB:{clear:()=>choices.clear?.promise,putKV:async()=>{}}};
  const Cloud=vm.runInNewContext(appCode+';Cloud',context);
  Object.assign(Cloud,{base:()=>base,user:{uid:'fixture'},firstK:true,state:'syncing',pushRecs:r=>uploads.push(...r),track(){},backfillSum(){},pollInbox(){}});
  Cloud.listenMonths(e=>errors.push(e));
  return {Cloud,phase,events,uploads,options,S,errors,recentReads,recent,timers,get reads(){return reads},emit(docs,changes=docs,cache=false){
    sync({docs,metadata:{fromCache:cache},docChanges(options){
      assert.equal(options.includeMetadataChanges,true);
      return changes.map(doc=>({type:'modified',doc}));
    }});
  }};
}

test('快取不能觸發首次同步；只發送中繼資料的伺服器快照仍會完整載入',async()=>{
  const t=fixture(), rows=doc([rec('server')]);
  t.emit([rows],[],true);
  assert.equal(t.reads,1); assert.equal(t.Cloud.decided,false);
  t.emit([rows],[]);
  t.phase.resolve([]); await flush();
  assert.deepEqual(t.events,[{ids:['server'],bulk:true}]); assert.equal(t.Cloud.state,'ok');
});

test('等待舊格式時只讀一次，採用最新完整快照，舊版不能蓋掉現代刪除標記',async()=>{
  const t=fixture();
  t.emit([doc([rec('old-stale')])]);
  t.emit([doc([rec('new'),rec('removed',2,{x:1})])],[]);
  t.phase.resolve([doc([rec('removed',3),rec('old-only')],false,true)]);
  await flush();
  assert.equal(t.reads,1); assert.deepEqual(t.events,[{ids:['new','removed','old-only'],bulk:true}]);
  assert.equal(t.S.byId.get('removed').x,1); assert.equal(t.S.byId.has('old-stale'),false);
});

test('首次同步有待確認寫入時不使用不完整資料；只變更中繼資料也會補齊',async()=>{
  const t=fixture(), rows=[rec('incoming')];
  t.emit([doc(rows,true)]);t.phase.resolve([]);await flush();
  assert.equal(t.Cloud.decided,false);assert.deepEqual(t.events,[]);
  t.emit([doc(rows)],[]);await flush();
  assert.deepEqual(t.events,[{ids:['incoming'],bulk:true}]);
});

test('同步後待寫入的月份會在確認事件恢復；重新連線會重新掃描完整資料',async()=>{
  const t=fixture();
  t.emit([]);t.phase.resolve([]);await flush();
  const rows=[rec('existing')];
  t.emit([doc(rows,true)]);
  assert.deepEqual(t.events,[]);
  t.emit([doc(rows)]);
  t.emit([doc([rec('cache')])],[],true);
  t.emit([doc([...rows,rec('missed')])],[]);await flush();
  assert.deepEqual(t.events,[{ids:['existing'],bulk:undefined},{ids:['missed'],bulk:undefined}]);
  assert.deepEqual([...t.S.byId.keys()],['existing','missed']);
});

test('使用者選擇並清空本機的期間，伺服器更新仍會暫存後一起寫回，不重傳本機帳目',async()=>{
  const pick=deferred(),clear=deferred(),t=fixture([rec('device')],{pick,clear});
  t.emit([doc([rec('cloud',1)])]);t.phase.resolve([]);await flush();
  assert.deepEqual(t.options,[[1,1]]);
  t.emit([doc([rec('cloud',3),rec('during-prompt')])]);
  pick.resolve('cloud');await flush();
  t.emit([doc([rec('cloud',2),rec('during-clear')])]);
  assert.deepEqual(t.events,[]);
  clear.resolve();await flush();
  assert.deepEqual([...t.S.byId.keys()],['cloud','during-prompt','during-clear']);
  assert.equal(t.S.byId.get('cloud').u,3);assert.deepEqual(t.uploads,[]);
});

test('舊格式讀取失敗時仍會同步新資料；登出後舊回呼不會套用記錄',async()=>{
  const online=fixture();
  online.emit([doc([rec('online')])]);online.phase.reject(new Error('unavailable'));await flush();
  assert.deepEqual(online.events,[{ids:['online'],bulk:true}]);
  const signedOut=fixture();
  signedOut.emit([doc([rec('old-user')])]);signedOut.Cloud.stop();signedOut.Cloud.user=null;
  signedOut.phase.resolve([]);await flush();signedOut.emit([doc([rec('late')])]);
  assert.deepEqual(signedOut.events,[]);
});

test('月份先於設定載入時，後續更新不會漏掉，也不會為同一 ID 建立多筆交易',async()=>{
  const t=fixture();t.Cloud.firstK=false;
  t.emit([doc([rec('initial')])]);t.phase.resolve([]);await flush();
  t.emit([doc([rec('initial',2),rec('added')])]);
  assert.deepEqual(t.events,[]);
  t.Cloud.firstK=true;await t.Cloud.maybeReconcile();
  assert.deepEqual(t.events,[{ids:['initial','added'],bulk:true}]);
  assert.equal(t.S.byId.get('initial').u,2);
});

test('讀舊帳本與最新月份同時啟動，但舊格式先到也不能提早結案',async()=>{
  const t=fixture();
  assert.equal(t.reads,1);
  t.phase.resolve([doc([rec('legacy')],false,true)]);await flush();
  assert.equal(t.Cloud.decided,false);assert.deepEqual(t.events,[]);
  t.emit([doc([rec('current')])]);await flush();
  assert.equal(t.Cloud.decided,true);
  assert.deepEqual(t.events,[{ids:['current','legacy'],bulk:true}]);
});

function monthSnapshot(records, options={}){
  const d=doc(records,!!options.pending);
  return {...d,exists:options.exists!==false,metadata:{...d.metadata,fromCache:!!options.cache}};
}
test('回前景先更新今天和正在看的月份，不重啟既有同步，保護新版本與刪除標記',async()=>{
  const t=fixture([rec('changed',3),rec('deleted',2)]);
  t.emit([doc([rec('changed',3),rec('deleted',2)])]);t.phase.resolve([]);await flush();
  t.Cloud.db={};t.S.view='home';t.S.day='2026-11-14';t.S.stack=[];
  const wake=t.Cloud.refreshRecent();
  assert.deepEqual(t.recentReads,['2026-12','2026-11']);
  await t.Cloud.refreshRecent();assert.equal(t.recentReads.length,2);
  t.recent.get('2026-12').resolve(monthSnapshot([rec('changed',2),rec('just-saved'),rec('deleted',5,{x:1})]));
  await flush();
  assert.equal(t.S.byId.get('just-saved').id,'just-saved');
  assert.equal(t.S.byId.get('changed').u,3);
  assert.equal(t.S.byId.get('deleted').x,1);
  t.recent.get('2026-11').resolve(monthSnapshot([rec('cached')],{cache:true}));
  await wake;
  assert.equal(t.S.byId.has('cached'),false);assert.equal(t.Cloud.decided,true);
  await t.Cloud.refreshRecent();assert.equal(t.recentReads.length,2);
  t.emit([doc([rec('live-update',7)])]);await flush();
  assert.equal(t.S.byId.get('live-update').u,7);
});

test('回前景快讀未完成對帳、不在線、待確認、讀取失敗或已切換使用者時不寫入',async()=>{
  const t=fixture();t.Cloud.db={};
  await t.Cloud.refreshRecent();assert.equal(t.recentReads.length,0);
  t.emit([]);t.phase.resolve([]);await flush();
  t.Cloud.online=false;await t.Cloud.refreshRecent();assert.equal(t.recentReads.length,0);
  t.Cloud.online=true;
  const p=t.Cloud.refreshRecent();
  t.recent.get('2026-12').resolve(monthSnapshot([rec('pending')],{pending:true}));await p;
  t.Cloud.wakeAt=0;const fail=t.Cloud.refreshRecent();
  t.recent.get('2026-12').reject(new Error('offline'));await fail;assert.equal(t.Cloud.state,'ok');
  t.Cloud.wakeAt=0;const q=t.Cloud.refreshRecent();
  t.Cloud.stop();t.Cloud.user={uid:'new-user'};
  t.recent.get('2026-12').resolve(monthSnapshot([rec('old-user')]));await q;
  assert.equal(t.S.byId.size,0);
});

test('Firebase 初始化與登入可和本機例行工作並行，帳目監聽仍等本機寫入完成',async()=>{
  const lib=deferred(),work=deferred(),events=[];
  const app={};
  const db={settings(){events.push('settings')},collection(){return {doc(){return {collection(){return {get(){events.push('legacy-read');return Promise.resolve([])}}}}}}}};
  const auth={onAuthStateChanged(ready){events.push('auth');ready({uid:'fixture'})}};
  const context={navigator:{onLine:true},window:{FIREBASE_CONFIG:{}},S:{},FB_URLS:['local-app','local-auth','local-db'],
    warmFirebaseScripts(){events.push('preload')},
    loadScripts(urls){events.push(urls.join(','));return lib.promise},
    localStorage:{getItem:()=> '2'},
    firebase:{apps:[app],app:()=>app,auth:()=>auth,firestore:()=>db},
    addEventListener(){},refreshCloudUI(){}};
  const cloud=vm.runInNewContext(appCode+';Cloud',context);cloud.start=()=>events.push('listen');
  const init=cloud.init(work.promise);
  assert.deepEqual(events,['preload','local-app,local-auth,local-db']);
  lib.resolve();await flush();
  assert.deepEqual(events,['preload','local-app,local-auth,local-db','settings','auth','legacy-read']);
  work.resolve();await init;
  assert.deepEqual(events,['preload','local-app,local-auth,local-db','settings','auth','legacy-read','listen']);
});

test('切回前景時讀取逾時只重試一次，遲到的原回覆不能覆蓋最新帳目',async()=>{
  const t=fixture();t.emit([]);t.phase.resolve([]);await flush();t.Cloud.db={};
  const wake=t.Cloud.refreshRecent();
  const old=t.recent.get('2026-12');
  t.timers.shift()();await flush();
  assert.deepEqual(t.recentReads,['2026-12','2026-12']);
  t.recent.get('2026-12').resolve(monthSnapshot([rec('saved',8)]));
  await wake;
  old.resolve(monthSnapshot([rec('saved',9),rec('late-response')]));
  await flush();
  assert.equal(t.S.byId.get('saved').u,8);
  assert.equal(t.S.byId.has('late-response'),false);
  assert.equal(t.Cloud.wakeRead,null);
});

test('兩次讀取都逾時時解除忙碌鎖，正常的即時監聽仍可同步',async()=>{
  const t=fixture();t.emit([]);t.phase.resolve([]);await flush();t.Cloud.db={};
  const wake=t.Cloud.refreshRecent();
  t.timers.shift()();await flush();
  t.timers.shift()();await wake;
  assert.deepEqual(t.recentReads,['2026-12','2026-12']);
  assert.equal(t.Cloud.wakeRead,null);
  t.emit([doc([rec('via-listener')])]);await flush();
  assert.equal(t.S.byId.has('via-listener'),true);
});

test('本機啟動尚未完成時登出，舊身分不得開始帳目監聽',async()=>{
  const work=deferred(),events=[];let authCallback;
  const auth={onAuthStateChanged(f){authCallback=f}};
  const app={};
  const ctx={navigator:{onLine:true},window:{FIREBASE_CONFIG:{}},S:{},FB_URLS:[],
    warmFirebaseScripts(){},loadScripts:async()=>{},localStorage:{getItem:()=> '2'},
    firebase:{apps:[app],app:()=>app,auth:()=>auth,firestore:()=>({settings(){}})},
    addEventListener(){},refreshCloudUI(){},clearTimeout};
  const cloud=vm.runInNewContext(appCode+';Cloud',ctx);cloud.start=()=>events.push('listen');
  const init=cloud.init(work.promise);
  await flush();authCallback({uid:'old'});authCallback(null);
  work.resolve();await init;
  assert.deepEqual(events,[]);
  assert.equal(cloud.state,'signedout');assert.equal(cloud.user,null);
});

test('即時雲端資料寫入失敗，未顯示成已同步，重試保留並使用更新的版本',async()=>{
  let reject=false;const t=fixture([],{persist:async()=>{if(reject)throw Error('fake disk rejection')}});
  t.emit([]);t.phase.resolve([]);await flush();
  reject=true;t.emit([doc([rec('new',1)])]);await flush();
  assert.equal(t.S.byId.has('new'),false);assert.match(t.Cloud.label(),/尚未存到/);
  t.emit([doc([rec('new',2)])]);await flush();
  assert.equal(t.Cloud.localIncoming.get('new').u,2);
  reject=false;t.timers.shift()();await flush();
  assert.equal(t.S.byId.get('new').u,2);assert.match(t.Cloud.label(),/已同步/);
});

test('首次同步收到資料但本機拒寫時，不結束對帳也不推送舊資料',async()=>{
  let reject=true;const t=fixture([],{persist:async()=>{if(reject)throw Error('fake disk rejection')}});
  t.emit([doc([rec('cloud',1)])]);t.phase.resolve([]);await flush();
  assert.equal(t.Cloud.decided,false);assert.equal(t.S.byId.has('cloud'),false);assert.equal(t.uploads.length,0);
  t.emit([doc([rec('cloud',2)])]);reject=false;t.timers.shift()();await flush();
  assert.equal(t.Cloud.decided,true);assert.equal(t.S.byId.get('cloud').u,2);
});
