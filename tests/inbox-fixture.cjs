// 收件匣測試共用的記憶體帳本（local-writes、inbox-order）。
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');

const html = readFileSync(new URL('../index.html', 'file://' + __filename), 'utf8');
function section(start, end) {
  const offset = html.indexOf(start);
  const stop = html.indexOf(end, offset);
  assert.ok(offset >= 0 && stop > offset);
  return html.slice(offset, stop);
}

function fixture(storage = {kv: new Map()}) {
  const rec = new Map();
  const S = {recs: [], byId: new Map(), settings: {}, kvu: {}, rules: [],
    accts: [{id: 'cash', name: '現金', cur: 'TWD'}], tpls: [],
    cats: {exp: [{n:'生活',subs:['舊分類']}], inc: []}};
  const D = {live: [], acct: new Map(S.accts.map(a => [a.id, a]))};
  const Cloud = {user: {uid: 'example-user'}, decided: true,
    writes: [], canSync: true, pushRecs(rows) {this.writes.push(...rows)},
    pushKV(key, value, stamp) {this.writes.push({key, value, stamp})},
    async waitForInboxSync() {return this.canSync}};
  const DB = {
    mem: false, failRec: false, failKV: false,
    async putRecs(rows) {
      if(this.failRec)throw new Error('mock record abort');
      for(const row of rows)rec.set(row.id, structuredClone(row));
    },
    async getKV(key) {return storage.kv.get(key)},
    async putKV(key, value) {
      if(this.failKV)throw new Error('mock KV abort');
      storage.kv.set(key, structuredClone(value));
    },
    async run(stores, callback) {
      const writes = new Map(storage.kv), requests = [];
      const store = {
        get(key) {const request = {result: writes.get(key)};requests.push(request);return request},
        put(value, key) {writes.set(key, structuredClone(value))}
      };
      const records=new Map(rec);
      callback({objectStore: name => name==='rec'?{put:row=>records.set(row.id,structuredClone(row))}:store});
      requests.forEach(r => r.onsuccess());
      if(this.failKV)throw new Error('mock KV abort');
      storage.kv = writes;
      if(stores.includes('rec'))for(const [id,row] of records)rec.set(id,row);
    }
  };
  const context = vm.createContext({
    DB, S, D, Cloud, DEC: {TWD:0,JPY:0,KRW:0}, crypto: require('node:crypto').webcrypto, firebase: {firestore:{FieldValue:{serverTimestamp:()=>0}}}, GOLD_U: {}, CURS:['TWD'], window: {Cloud, addEventListener() {}}, structuredClone, setTimeout, clearTimeout, performance,
    document: {querySelectorAll: () => []}, dayDiff: () => 0, toast() {}, ruleTag: () => '', ensureCats() {}, recompute() {D.live = S.recs.filter(r => !r.x)}, scheduleRender() {},
    spMerge: fs => fs, evalAmt: Number,
    val: r => r.m + (r.f || 0) + (r.d || 0), uid: () => require('node:crypto').randomUUID(), async fixOsGroups() {}, r2: n => n, fmt: String, TODAY: () => '2026-01-01', NOWTM: () => '12:00',
    balAt: () => D.live.reduce((sum,r) => sum + r.m, 0),
    addMonths(date, months) {return '2026-' + String(1 + months).padStart(2, '0') + '-01'}
  });
  vm.runInContext([
    section('class LocalWriteError', 'function rateOf'),
    section('let recordWrites', '/* ================= recurring'),
    section('function amortize(', '/* 子類別改名'),
    section('async function renProj(', 'function ruleName('),
    section('async function renameSub(', '/* ================= record building'),
    section('const OS_RATE=', '/* ===== MOZE'),
    section('function buildRecords0(', 'function recordToForm('),
    section('function holdCodeOf(', 'let _hsT='),
    section('function notifKeys(', 'function monthCashCard('),
    section('const INBOX_SOURCES=', 'function inboxSharedStatus()'),
    section('function gkey(', 'function grpMembers('),
    section('function groupTitleMerchant(', 'function openGroupEditor('),
    'let inboxBusy=Promise.resolve();',
    section('const inboxAwaitingCloud=', 'function processInbox(docs)'),
    section('function inboxReceivePending(', "ACT['copy-uid']")
  ].join('\n'), context);
  return {context, S, D, Cloud, DB, rec, get kv() {return storage.kv},
    run(code) {return vm.runInContext(code, context)}};
}

module.exports = {fixture, section, html};
