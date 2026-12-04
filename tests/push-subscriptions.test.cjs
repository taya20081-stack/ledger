const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const slice=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const sources=slice('const VAPID_PUB=','function ntfCfg()')+
  slice("let _ntfLast=''","function ntfLater()")+
  slice('function b64u(','function pageNotify()')+
  '\n({ntfSync,ntfEnable,ntfDisable,ntfKeepCurrent,ntfWrite,VAPID_KID,VAPID_PUB,b64u})';
function mock(){
  const toasts=[];let device=null,deny=false,writes=0,opts;
  const ref={get:async()=>snapshot()};
  const pending=[],appWindow={},date='2026-01-01';
  const S={settings:{pushSubs:[]},stack:[],ready:true};
  const makeSubscription=k=>({endpoint:'https://push.example/'+k,expirationTime:null,
    options:{applicationServerKey:opts.b64u(opts.VAPID_PUB).buffer},
    toJSON(){return {endpoint:this.endpoint,keys:{auth:'fake-auth',p256dh:'fake-key'}}},
    async unsubscribe(){device=null;return true}});
  const registration={pushManager:{getSubscription:async()=>device,
    subscribe:async()=>device=makeSubscription('new-current')}};
  const getKeys=ep=>({endpoint:'https://push.example/'+ep,keys:{auth:'fake-auth',p256dh:'fake-key'},k:opts.VAPID_KID});
  let server;
  const snapshot=()=>({exists:!!server,data:()=>server});
  const Cloud={online:true,user:{uid:'test-owner'},base:()=>({collection:()=>({doc:()=>ref})}),
    db:{async runTransaction(fn){
      const next=[];const result=await fn({get:async()=>snapshot(),set:(...x)=>next.push(x)});
      if(deny)throw Error('mock denial');
      for(const [,data] of next) {server={...server,...data};writes++;}
      return result;
    }}};
  const Notification={permission:'granted',requestPermission:async()=>Notification.permission};
  const navigator={onLine:true,userAgent:'Mock iPhone',serviceWorker:{ready:Promise.resolve(registration),getRegistration:async()=>registration}};
  Object.assign(appWindow,{Cloud,Notification,PushManager:function(){}});
  opts=vm.runInNewContext(sources,{S,Cloud,window:appWindow,navigator,Notification,pending,
    atob,console:{warn(){}},notifyItems:()=>[{id:'synthetic-schedule'}],TODAY:()=>date,render(){},toast:x=>toasts.push(x),
    saveKV:async(k,v)=>{S[k]=v}});
  server={subs:JSON.stringify([getKeys('current'),getKeys('old')]),items:'[]'};
  S.settings.pushSubs=JSON.parse(server.subs);
  device=makeSubscription('current');
  return {...opts,Cloud,S,Notification,navigator,toasts,get server(){return server},get writes(){return writes},
    get device(){return device},set device(d){device=d},set deny(d){deny=d},getKeys,makeSubscription,
    setLocal(...ids){S.settings.pushSubs=ids.map(getKeys);}};
}
const endpoints=x=>JSON.parse(x.server.subs).map(s=>s.endpoint.split('/').at(-1));
test('關閉目前裝置後，重新開啟再只保留這台；同時保留提醒排程',async()=>{
  const x=mock();
  await x.ntfDisable();assert.equal(x.device,null);assert.deepEqual(endpoints(x),['old']);
  await x.ntfEnable();assert.deepEqual(endpoints(x),['old','new-current']);
  await x.ntfKeepCurrent();assert.deepEqual(endpoints(x),['new-current']);
  assert.equal(x.server.only,true);
  assert.deepEqual(JSON.parse(x.server.items),[{id:'synthetic-schedule'}]);
  assert.equal(x.toasts.at(-1),'雲端已只保留這台的推播');
});
test('只保留這台可在同一台已關閉的裝置直接復原有權限的訂閱',async()=>{
  const x=mock();await x.ntfDisable();assert.equal(x.device,null);
  await x.ntfKeepCurrent();assert.deepEqual(endpoints(x),['new-current']);
});
test('不同裝置的舊設定不會由新版重新寫回雲端',async()=>{
  const x=mock();
  await x.ntfKeepCurrent();
  x.setLocal('current','old');x.device=x.makeSubscription('old');
  await x.ntfSync(true);assert.deepEqual(endpoints(x),['current']);assert.equal(x.server.only,true);
  await x.ntfEnable();assert.deepEqual(endpoints(x),['current']);
  assert.match(x.toasts.at(-1),/目前只保留另一台/);
});
test('雲端拒絕、未登入或訂閱無效時，不動既有訂閱、不顯示成功',async()=>{
  const x=mock();
  x.deny=true;
  await x.ntfKeepCurrent();assert.deepEqual(endpoints(x),['current','old']);
  assert.equal(x.writes,0);assert.match(x.toasts.at(-1),/尚未確認/);
  x.deny=false;x.Notification.permission='denied';await x.ntfKeepCurrent();
  assert.equal(x.writes,0);assert.match(x.toasts.at(-1),/先允許/);
  x.Notification.permission='granted';x.device.expirationTime=0;
  await x.ntfKeepCurrent();assert.equal(x.writes,0);assert.match(x.toasts.at(-1),/失效/);
  x.Cloud.user=null;await x.ntfKeepCurrent();assert.equal(x.writes,0);assert.match(x.toasts.at(-1),/登入/);
});
test('推播提醒設定不再顯示立即更新排程，保留單一裝置操作',()=>{
  const ui=slice('function pageNotify()','PAGES.notify=pageNotify');
  assert.doesNotMatch(ui,/立即更新排程/);
  assert.match(ui,/只保留這台/);
  assert.match(ui,/筆推播訂閱/);
});
