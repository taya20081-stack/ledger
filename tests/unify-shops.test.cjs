const assert = require('node:assert/strict');
const {test} = require('node:test');
const {fixture} = require('./inbox-fixture.cjs');

test('商家寫法統一為 7-ELEVEN，其他店名不動', () => {
  const f = fixture();
  for (const s of ['7-11', '7-Eleven', '7 11', '711', '７－１１', 'Seven Eleven', '7-ELEVEN'])
    assert.equal(f.run(`fixShop(${JSON.stringify(s)})`), '7-ELEVEN', s);
  assert.equal(f.run("fixShop('7-11 中壢店')"), '7-ELEVEN 中壢店');
  assert.equal(f.run("fixShop('7-11超商')"), '7-ELEVEN超商');
  for (const s of ['全家', '17-11號', '7110 商行', '711號便當', '路易莎 711', '7-11旁早餐店']) assert.equal(f.run(`fixShop(${JSON.stringify(s)})`), s);
});

test('舊資料改名前後筆數與總資產守恆，備份失敗則不改', async () => {
  const f = fixture();
  await f.run("mutate([{id:'a',m:-45,f:-1,sh:'',dt:'2026-01-01'},{id:'b',m:100,sh:'全家',dt:'2025-03-01'}])");
  for (const r of [{id:'c',m:-30,sh:'7-11',dt:'2024-05-01'},{id:'d',m:-20,sh:'7-Eleven',dt:'2026-01-02'}]) {f.S.recs.push(r);f.S.byId.set(r.id,r);f.D.live.push(r)}
  f.D.live = f.S.recs = [...f.S.byId.values()];
  f.S.rules = [{id:'r',fs:{sh:'7-11',splits:[{sh:'711'}]}}];
  f.S.sellers = {'12345678':'7-11'};
  const total = () => [...f.S.byId.values()].reduce((s, r) => s + r.m + (r.f || 0), 0);
  const before = total(), count = f.S.byId.size;
  f.context.cloudBackup = async () => false;
  assert.equal(await f.run('unifyShops()'), 0);
  assert.equal(f.S.byId.get('c').sh, '7-11');
  let backups = 0;
  f.context.cloudBackup = async () => {backups++;return true};
  assert.equal(await f.run('unifyShops()'), 2);
  assert.equal(total(), before);
  assert.equal(f.S.byId.size, count);
  assert.deepEqual(['a','b','c','d'].map(id => f.S.byId.get(id).sh), ['', '全家', '7-ELEVEN', '7-ELEVEN']);
  assert.equal(f.S.rules[0].fs.splits[0].sh, '7-ELEVEN');
  assert.equal(f.S.sellers['12345678'], '7-ELEVEN');
  assert.equal(await f.run('unifyShops()'), 0);
  assert.equal(backups, 1);
});

test('rename_shop：舊新紀錄都改名、只比對整個店名、總資產守恆', async () => {
  const f = fixture();
  f.context.cloudBackup = async () => true;
  await f.run("mutate([{id:'a',m:-60,sh:'路易莎',dt:'2024-01-01'},{id:'b',m:-70,sh:'路易莎咖啡 中壢店',dt:'2026-01-01'},{id:'c',m:500,sh:'路易莎旁書店',dt:'2026-01-01'}])");
  f.D.live = [...f.S.byId.values()];
  const total = () => [...f.S.byId.values()].reduce((s, r) => s + r.m, 0);
  const before = total();
  await f.run("setShopAlias(['路易莎','路易莎咖啡','Louisa'],'LOUISA Coffee')");
  assert.equal(await f.run('unifyShops()'), 2);
  assert.equal(total(), before);
  assert.deepEqual(['a','b','c'].map(id => f.S.byId.get(id).sh), ['LOUISA Coffee', 'LOUISA Coffee 中壢店', '路易莎旁書店']);
  await f.run("mutate([{id:'d',m:-1,sh:'louisa',dt:'2026-01-02'}])");
  assert.equal(f.S.byId.get('d').sh, 'LOUISA Coffee');
  assert.equal(f.run("fixShop('LOUISA Coffee')"), 'LOUISA Coffee');
  await f.run("setShopAlias(['LOUISA Coffee'],'路易莎')");
  assert.equal(f.run("fixShop('Louisa')"), '路易莎');
  assert.equal(f.run("fixShop('路易莎')"), '路易莎');
});

test('收件匣狀態寫進 kv/botinfo：版本、時間、未完成指令，不含金額', () => {
  const vm = require('node:vm');
  const {section} = require('./inbox-fixture.cjs');
  const writes = [];
  const Cloud = vm.runInNewContext('({' + section('  inboxStatusRow(d){', '  observeInbox(snap){') + '})',
    {window: {APP_VER: 'v0'}, inboxInvalidReason: () => '', inboxWhy: () => ({c: '週期修改未套用'}), inboxEditTargets: () => [], inboxIdTargets: () => []});
  Cloud.base = () => ({collection: () => ({doc: () => ({set: async v => {writes.push(v)}})})});
  const doc = (id, data) => ({id, data: () => data});
  Cloud.reportInbox([doc('z', {_ledgerInbox: {state: 'completed'}}), doc('a', {kind: 'rename_shop', amt: 999}), doc('b', {kind: 'del', dt: '2026-01-02', n: '高鐵', _ledgerInbox: {state: 'invalid'}}),
    doc('c', {kind: 'updrule', sp: '[{"n":"本薪","amt":1}]', _ledgerInbox: {state: 'invalid'}})]);
  const got = JSON.parse(writes[0].inbox);
  assert.equal(got.ver, 'v0');
  assert.deepEqual(got.pending.map(p => [p.id, p.kind, p.state, p.dt, p.n, p.why]), [
    ['a', 'rename_shop', 'queued', '', '', undefined], ['b', 'del', 'invalid', '2026-01-02', '高鐵', '目前符合的記錄 0 筆'], ['c', 'updrule', 'invalid', '', '本薪', '週期修改未套用']]);
  assert.ok(!writes[0].inbox.includes('999'));
  Cloud.reportInbox([]);
  assert.deepEqual(JSON.parse(writes[1].inbox).pending, []);
});

test('指令回條寫進 inboxDone 固定欄位；舊的無效指令不擠掉新指令', async () => {
  const f = fixture();
  const writes = [];
  f.context.window.APP_VER = 'v0';
  f.Cloud.base = () => ({collection: () => ({doc: () => ({set: async v => {writes.push(v)}})})});
  f.run("rememberInboxDone(inboxDoneInfo({id:'abc',data:()=>({dt:'2026-01-02',tm:'21:27',n:'95汽油',amt:100})}))");
  const [[slot, raw]] = Object.entries(writes[0].inboxDone);
  assert.match(slot, /^k\d{1,3}$/);
  const row = JSON.parse(raw);
  assert.deepEqual([row.id, row.kind, row.dt, row.tm, row.n, row.ver], ['abc', 'exp', '2026-01-02', '21:27', '95汽油', 'v0']);
  assert.ok(!raw.includes('100'));

  const vm = require('node:vm');
  const {section} = require('./inbox-fixture.cjs');
  const out = [];
  const Cloud = vm.runInNewContext('({' + section('  inboxStatusRow(d){', '  observeInbox(snap){') + '})',
    {window: {APP_VER: 'v0'}, inboxInvalidReason: () => 'x', inboxWhy: () => ({})});
  Cloud.base = () => ({collection: () => ({doc: () => ({set: async v => {out.push(v)}})})});
  const old = Array.from({length: 45}, (_, i) => ({id: 'old' + i, data: () => ({_ledgerInbox: {state: 'invalid'}})}));
  Cloud.reportInbox([...old, {id: 'today', data: () => ({dt: '2026-12-23', _ledgerInbox: {state: 'invalid'}})}, {id: 'new', data: () => ({})}]);
  const got = JSON.parse(out[0].inbox);
  assert.equal(got.total, 47);
  assert.equal(got.pending.length, 40);
  assert.deepEqual(got.pending.slice(0, 2).map(p => p.id), ['new', 'today']);
});
