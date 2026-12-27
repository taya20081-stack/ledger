const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
const cut = (from, to) => { const a = html.indexOf(from), b = html.indexOf(to, a); assert.ok(a > 0 && b > a, from); return html.slice(a, b); };
const code = 'const Cloud={' + cut('  applyKvDoc(doc,changed){', '  async refreshRecent(){') +
  cut('  queueIncomingRows(rows){', '  listenMonths(onErr){') + '};\n' +
  cut('function applyRemoteRecs(', 'async function replaceFromCloud');

const rec = (id, a, m, dt, extra = {}) => ({id, a, m, dt, u: 1, ...extra});
const monthSnap = rows => ({exists: rows.length > 0, metadata: {hasPendingWrites: false},
  data: () => ({r: Object.fromEntries(rows.map(r => [r.id, JSON.stringify(r)]))})});
const assets = S => S.recs.filter(r => !r.x).reduce((n, r) => n + r.m + (r.f || 0), 0);

function fixture(local, cloud, {fail = false} = {}) {
  const reads = [], calls = [];
  const S = {recs: local.map(r => ({...r})), kvu: {}, view: 'home', stack: [], day: '2026-12-27'};
  S.byId = new Map(S.recs.map(r => [r.id, r]));
  const base = {collection: name => name === 'kv'
    ? {get: async o => { assert.equal(o.source, 'server'); return []; }}
    : {doc: month => ({get: async o => { assert.equal(o.source, 'server'); reads.push(month);
        if (fail) throw new Error('unavailable'); return monthSnap(cloud[month] || []); }})}};
  const ctx = {S, DB: {mem: false, putRecs: async () => {}}, MCOL: 'mon', TODAY: () => '2026-12-27',
    queueRecordWrite: f => f(), ensureCats() {}, recompute() {}, actLogAdd() {}, scheduleRender() {},
    refreshCloudUI() {}, ntfLater() {}, clearTimeout, setTimeout, Map, Set, Date, Promise, Error};
  const Cloud = vm.runInNewContext(code + '\nCloud', ctx);
  Object.assign(Cloud, {user: {uid: 'u'}, db: {}, q: new Map(), decided: true, deleting: false,
    cloudU: new Map(), srv: new Set(), remoteKV: {}, base: () => base,
    drain: () => calls.push('drain'), pollInbox: () => calls.push('inbox')});
  return {Cloud, S, reads, calls};
}

const local = [rec('a', 'bank', 10000, '2026-10-01'), rec('old', 'cash', 500, '2022-04-02')];

test('下拉同步只讀近月，轉帳進來前後總資產守恆', async () => {
  const cloud = {'2026-12': [rec('out', 'bank', -3000, '2026-12-27'), rec('in', 'cash', 3000, '2026-12-27')]};
  const {Cloud, S, reads, calls} = fixture(local, cloud);
  const before = assets(S);
  await Cloud.pullRefresh();
  assert.deepEqual([...reads], ['2026-10', '2026-11', '2026-12', '2027-01']);
  assert.equal(S.recs.length, 4);
  assert.equal(assets(S), before);
  await Cloud.pullRefresh();
  assert.equal(S.recs.length, 4, '重複同步不重複入帳');
  assert.equal(assets(S), before);
  assert.deepEqual(calls.slice(0, 2), ['drain', 'inbox']);
});

test('分期各期同步後，總資產只減少一次本金加手續費', async () => {
  const cloud = {'2026-12': [rec('i1', 'card', -500, '2026-12-05', {f: -10})], '2027-01': [rec('i2', 'card', -500, '2027-01-05')]};
  const {Cloud, S} = fixture(local, cloud);
  const before = assets(S);
  await Cloud.pullRefresh();
  await Cloud.pullRefresh();
  assert.equal(assets(S), before - 1010);
});

test('讀取失敗時丟出錯誤且帳本不變', async () => {
  const {Cloud, S} = fixture(local, {}, {fail: true});
  const before = assets(S);
  await assert.rejects(Cloud.pullRefresh(), /unavailable/);
  assert.equal(assets(S), before);
});
