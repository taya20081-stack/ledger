const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./inbox-fixture.cjs');

// 一批指令共用同一個假 Firestore；陣列順序模擬 SDK 回傳的文件 ID 順序（與建立順序無關）。
function batch(list) {
  const docs = list.map(([id, data]) => {
    let current = {...data};
    const doc = {id, data: () => current};
    doc.ref = {id, path: 'users/example-user/inbox/' + id, async delete() {current = null},
      patch(p) {current = {...current, ...p}}};
    return doc;
  });
  const db = {async runTransaction(cb) {
    const writes = [];
    const value = await cb({
      get: async ref => {const d = docs.find(x => x.ref === ref); return {id: d.id, ref, exists: !!d.data(), data: d.data}},
      update: (ref, p) => writes.push([ref, p]),
    });
    for (const [ref, p] of writes) ref.patch(p);
    return value;
  }};
  return {docs, db};
}
// times 為 null 代表查詢建立時間失敗
async function run(f, list, times) {
  const {docs, db} = batch(list);
  const calls = [];
  f.Cloud.db = db;
  f.Cloud.cfg = {projectId: 'demo'};
  f.Cloud.user.getIdToken = async () => 'token';
  f.context.AbortController = AbortController;
  f.context.fetch = async (url, opt) => {
    calls.push({url, body: JSON.parse(opt.body)});
    if (!times) return {ok: false};
    return {ok: true, json: async () => docs.map(d => ({found: {
      name: 'projects/demo/databases/(default)/documents/' + d.ref.path, createTime: times[d.id]}}))};
  };
  f.context.docs = docs;
  await f.run('processInbox(docs); inboxBusy');
  return {docs, calls};
}
const total = f => f.D.live.reduce((sum, r) => sum + r.m, 0);
const add = {kind: 'exp', amt: 100, a: 'cash', c: '生活', s: '舊分類', n: '煤油', dt: '2026-01-01', tm: '12:00'};
const edit = {kind: 'edit', n: '煤油', dt: '2026-01-01', amt: 120, ntm: '19:43'};
const del = {kind: 'del', n: '煤油', dt: '2026-01-01'};

test('文件 ID 順序顛倒時，依建立時間先新增再修改，總資產只扣修改後金額', async () => {
  const f = fixture();
  // .5Z 晚於整秒的 Z：小數位數不同也要排對
  const {calls, docs} = await run(f, [['a-edit', edit], ['b-add', add]],
    {'a-edit': '2026-01-01T00:00:00.5Z', 'b-add': '2026-01-01T00:00:00Z'});
  assert.equal(f.D.live.length, 1);
  assert.equal(f.D.live[0].tm, '19:43');
  assert.equal(total(f), -120);
  assert.ok(docs.every(d => d.data() === null));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /documents:batchGet$/);
  assert.equal(calls[0].body.documents[0], 'projects/demo/databases/(default)/documents/users/example-user/inbox/a-edit');
});

test('新增、修改、刪除同一批：總資產回到原值', async () => {
  const f = fixture();
  await run(f, [['a', del], ['b', edit], ['c', add]],
    {a: '2026-01-01T00:00:03Z', b: '2026-01-01T00:00:02Z', c: '2026-01-01T00:00:01Z'});
  assert.equal(f.D.live.length, 0);
  assert.equal(total(f), 0);
});

test('先刪舊的再新增（改單方式）：照建立時間只刪舊筆', async () => {
  const f = fixture();
  await run(f, [['old', add]], {});
  await run(f, [['a-add', {...add, amt: 80}], ['b-del', del]],
    {'a-add': '2026-01-01T00:00:02Z', 'b-del': '2026-01-01T00:00:01Z'});
  assert.equal(f.D.live.length, 1);
  assert.equal(total(f), -80);
});

test('查不到建立時間時，修改排在新增之後', async () => {
  const f = fixture();
  await run(f, [['a-edit', edit], ['b-add', add]], null);
  assert.equal(total(f), -120);
});

test('轉帳與時間更正順序顛倒：兩側都更正，總資產守恆', async () => {
  const f = fixture();
  f.S.accts.push({id: 'bank', name: '銀行', cur: 'TWD'});
  f.D.acct.set('bank', f.S.accts.at(-1));
  const tr = {kind: 'transfer', a: 'cash', a2: 'bank', amt: 500, cu: 'TWD', dt: '2026-01-01', tm: '12:00'};
  await run(f, [['a-fix', {...tr, ntm: '13:00'}], ['b-tr', tr]],
    {'a-fix': '2026-01-01T00:00:02Z', 'b-tr': '2026-01-01T00:00:01Z'});
  assert.equal(f.D.live.length, 2);
  assert.ok(f.D.live.every(r => r.tm === '13:00'));
  assert.equal(total(f), 0);
});

test('回條附上耗時（同步、開始、處理），不含金額，總資產照指令變動', async () => {
  const f = fixture();
  const writes = [];
  f.context.window.APP_VER = 'v0';
  f.Cloud.base = () => ({collection: () => ({doc: () => ({set: async v => {writes.push(v)}})})});
  f.Cloud.decidedAt = 5;
  await run(f, [['a', add]], {});
  assert.equal(total(f), -100);
  const row = JSON.parse(Object.values(writes[0].inboxDone)[0]);
  assert.deepEqual(Object.keys(row.t), ['cold', 'sync', 'start', 'run']);
  assert.equal(row.t.sync, 5);
  assert.ok(row.t.start >= 0 && row.t.run >= 0);
  assert.equal(row.from, undefined);
  assert.equal(row.amt, undefined);
});
