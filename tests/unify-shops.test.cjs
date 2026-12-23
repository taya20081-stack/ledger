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
