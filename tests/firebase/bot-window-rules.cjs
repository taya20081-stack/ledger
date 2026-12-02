// 機器人月份視窗規則測試：node tests/firebase/bot-window-rules.cjs（需 Firestore Emulator，見 firebase/PUBLISH.md）
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):[0-9]+$/);
const {initializeTestEnvironment, assertFails, assertSucceeds} = require('@firebase/rules-unit-testing');
const {doc, getDoc, getDocs, collection, setDoc, deleteDoc} = require('firebase/firestore');

const rules = readFileSync(__dirname + '/../../firebase/firestore.rules', 'utf8')
  .replaceAll('OWNER_UID', 'ow').replaceAll('CHATGPT_BOT_UID', 'gpt')
  .replaceAll('CLAUDE_BOT_UID', 'cl').replaceAll('ACTIONS_BOT_UID', 'act');
const p = n => String(n).padStart(2, '0');
function twMonth(offset) {
  const now = new Date(Date.now() + 8 * 3600e3);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1);
}

test('機器人只能 get 當月前 1 個月到後 3 個月（M-1 ~ M+3），其餘月份、列舉、刪除一律拒絕', async () => {
  const env = await initializeTestEnvironment({projectId: 'demo-ledger-window', firestore: {rules}});
  try {
    const months = [-3,-2,-1,0,3,4,5].map(twMonth);
    await env.withSecurityRulesDisabled(async ctx => {
      for (const m of months) await setDoc(doc(ctx.firestore(), 'users/ow/mon/' + m), {r: {}});
      await setDoc(doc(ctx.firestore(), 'users/ow/kv/botinfo'), {accts: '[]'});
      await setDoc(doc(ctx.firestore(), 'users/ow/kv/settings'), {j: '{}'});
      await setDoc(doc(ctx.firestore(), 'users/other/mon/' + twMonth(0)), {r: {}});
    });
    const ownerDb = env.authenticatedContext('ow').firestore();
    for (const bot of ['gpt', 'cl']) {
      const db = env.authenticatedContext(bot).firestore();
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + months[0])));        // M-3
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + months[1])));        // M-2
      await assertSucceeds(getDoc(doc(db, 'users/ow/mon/' + months[2])));     // M-1
      await assertSucceeds(getDoc(doc(db, 'users/ow/mon/' + months[3])));     // 當月
      await assertSucceeds(getDoc(doc(db, 'users/ow/mon/' + months[4])));     // M+3
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + months[5])));        // M+4
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + months[6])));        // M+5
      await assertFails(getDoc(doc(db, 'users/ow/mon/2026-13')));
      await assertFails(getDocs(collection(db, 'users/ow/mon')));
      await assertFails(deleteDoc(doc(db, 'users/ow/mon/' + months[3])));
      await assertFails(getDoc(doc(db, 'users/other/mon/' + months[3])));
      await assertSucceeds(getDoc(doc(db, 'users/ow/kv/botinfo')));
      await assertFails(getDoc(doc(db, 'users/ow/kv/settings')));
    }
    // 擁有者不受視窗限制
    for (const m of months) await assertSucceeds(getDoc(doc(ownerDb, 'users/ow/mon/' + m)));
    await assertSucceeds(getDocs(collection(ownerDb, 'users/ow/mon')));
    // 其他帳號、未登入、動作帳號都不能讀月份
    await assertFails(getDoc(doc(env.authenticatedContext('stranger').firestore(), 'users/ow/mon/' + months[3])));
    await assertFails(getDoc(doc(env.authenticatedContext('act').firestore(), 'users/ow/mon/' + months[3])));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/ow/mon/' + months[3])));
    // 寫入：ChatGPT 可寫 r，Claude 不可
    await assertSucceeds(setDoc(doc(env.authenticatedContext('gpt').firestore(), 'users/ow/mon/' + months[3]), {r: {x: 's'}}));
    await assertFails(setDoc(doc(env.authenticatedContext('cl').firestore(), 'users/ow/mon/' + months[3]), {r: {x: 's'}}));
    // inbox：機器人只能新增且不可自帶標記
    const claude = env.authenticatedContext('cl').firestore();
    await assertSucceeds(setDoc(doc(claude, 'users/ow/inbox/c1'), {kind: 'exp'}));
    await assertFails(setDoc(doc(claude, 'users/ow/inbox/c2'), {kind: 'exp', _ledgerInbox: {state: 'completed'}}));
    await assertFails(getDoc(doc(claude, 'users/ow/inbox/c1')));
  } finally {
    await env.cleanup();
  }
});
