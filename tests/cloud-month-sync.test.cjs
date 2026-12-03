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
  const base={collection(name) {
    if(name==='mon')return {onSnapshot(opts,f){assert.equal(opts.includeMetadataChanges,true);sync=f;return ()=>{}}};
    if(name==='months')return {get(opts){assert.equal(opts.source,'server');reads++;return phase.promise}};
    if(name==='kv')return {doc(){return {set(){return Promise.resolve()}}},get(){return Promise.resolve([])}};
    throw new Error(name);
  }};
  const applyRemoteRecs=(list,bulk)=>{
    events.push({ids:Array.from(list,x=>x.id),bulk});
    for(const r of list)if((S.byId.get(r.id)?.u??-1)<(r.u||0))S.byId.set(r.id,r);
    S.recs=[...S.byId.values()];
    return list.length;
  };
  const context={navigator:{onLine:true},S,D,Date,Map,Set,Promise,SYNC_KV:[],applyRemoteRecs,refreshCloudUI(){},scheduleRender(){},
    $:()=>null,askSyncMode:(localN,cloudN)=>{options.push([localN,cloudN]);return choices.pick.promise},
    recompute(){D.live=S.recs.filter(r=>!r.x)},render(){},bkAutoSoon(){},toast(){},botInfo(){return {}},
    showBusy(){},hideBusy(){},defaultCats(){return {}}, DB:{clear:()=>choices.clear?.promise,putKV:async()=>{}}};
  const Cloud=vm.runInNewContext(appCode+';Cloud',context);
  Object.assign(Cloud,{base:()=>base,user:{uid:'fixture'},firstK:true,state:'syncing',pushRecs:r=>uploads.push(...r),track(){},backfillSum(){},pollInbox(){}});
  Cloud.listenMonths(e=>errors.push(e));
  return {Cloud,phase,events,uploads,options,S,errors,get reads(){return reads},emit(docs,changes=docs,cache=false){
    sync({docs,metadata:{fromCache:cache},docChanges(options){
      assert.equal(options.includeMetadataChanges,true);
      return changes.map(doc=>({type:'modified',doc}));
    }});
  }};
}

test('快取不能觸發首次同步；只發送中繼資料的伺服器快照仍會完整載入',async()=>{
  const t=fixture(), rows=doc([rec('server')]);
  t.emit([rows],[],true);
  assert.equal(t.reads,0); assert.equal(t.Cloud.decided,false);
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
  t.emit([doc(rows)],[]);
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
  t.emit([doc([...rows,rec('missed')])],[]);
  assert.deepEqual(t.events,[{ids:['existing'],bulk:undefined},{ids:['existing','missed'],bulk:undefined}]);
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
