// 機器人按月授權規則測試：node tests/firebase/bot-grant-rules.cjs（需 Firestore Emulator，見 firebase/PUBLISH.md）
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^(localhost|127\.0\.0\.1):[0-9]+$/);
const {initializeTestEnvironment, assertFails, assertSucceeds} = require('@firebase/rules-unit-testing');
const {doc, getDoc, getDocs, collection, setDoc, deleteDoc, Timestamp, serverTimestamp} = require('firebase/firestore');

const rules = readFileSync(__dirname + '/../../firebase/firestore.rules', 'utf8')
  .replaceAll('OWNER_UID', 'ow').replaceAll('CHATGPT_BOT_UID', 'gpt')
  .replaceAll('CLAUDE_BOT_UID', 'cl').replaceAll('ACTIONS_BOT_UID', 'act');
const M = '2026-11', OTHER = '2026-12';
const later = min => Timestamp.fromMillis(Date.now() + min * 60e3);

test('機器人只能在授權月份、有效期內 get；未授權、過期、別月、別的機器人一律拒絕', async () => {
  const env = await initializeTestEnvironment({projectId: 'demo-ledger-grant', firestore: {rules}});
  try {
    const admin = async fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));
    await admin(async db => {
      for (const m of [M, OTHER]) await setDoc(doc(db, 'users/ow/mon/' + m), {r: {}});
      await setDoc(doc(db, 'users/ow/kv/botinfo'), {accts: '[]'});
      await setDoc(doc(db, 'users/other/mon/' + M), {r: {}});
    });
    const cl = env.authenticatedContext('cl').firestore();
    const gpt = env.authenticatedContext('gpt').firestore();
    const owner = env.authenticatedContext('ow').firestore();

    // 平時：沒有任何授權，兩個機器人都讀不到
    for (const db of [cl, gpt]) {
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + M)));
      await assertFails(getDoc(doc(db, 'users/ow/mon/' + OTHER)));
    }

    // 擁有者授權 Claude 讀 M，30 分鐘
    await assertSucceeds(setDoc(doc(owner, 'users/ow/ai_grants/claude'), {month: M, expiresAt: later(30), at: serverTimestamp()}));
    await assertSucceeds(getDoc(doc(cl, 'users/ow/mon/' + M)));               // 授權內
    await assertFails(getDoc(doc(cl, 'users/ow/mon/' + OTHER)));              // 別的月份
    await assertFails(getDoc(doc(gpt, 'users/ow/mon/' + M)));                 // 別的機器人
    await assertFails(getDocs(collection(cl, 'users/ow/mon')));               // 不可列舉
    await assertFails(deleteDoc(doc(cl, 'users/ow/mon/' + M)));               // 不可刪除
    await assertFails(getDoc(doc(cl, 'users/other/mon/' + M)));               // 別人的帳本
    await assertFails(getDoc(doc(env.authenticatedContext('act').firestore(), 'users/ow/mon/' + M)));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'users/ow/mon/' + M)));

    // 機器人可看自己的授權，不可看別人的、不可自己授權或延長
    await assertSucceeds(getDoc(doc(cl, 'users/ow/ai_grants/claude')));
    await assertFails(getDoc(doc(cl, 'users/ow/ai_grants/chatgpt')));
    await assertFails(getDocs(collection(cl, 'users/ow/ai_grants')));
    await assertFails(setDoc(doc(cl, 'users/ow/ai_grants/claude'), {month: OTHER, expiresAt: later(30), at: serverTimestamp()}));
    await assertFails(setDoc(doc(gpt, 'users/ow/ai_grants/chatgpt'), {month: M, expiresAt: later(30), at: serverTimestamp()}));

    // 讀取紀錄：授權內的機器人可新增自己的紀錄；冒名、別月、讀回都拒絕
    await assertSucceeds(setDoc(doc(cl, 'users/ow/ai_reads/r1'), {bot: 'claude', month: M, at: serverTimestamp()}));
    await assertFails(setDoc(doc(cl, 'users/ow/ai_reads/r2'), {bot: 'chatgpt', month: M, at: serverTimestamp()}));
    await assertFails(setDoc(doc(cl, 'users/ow/ai_reads/r3'), {bot: 'claude', month: OTHER, at: serverTimestamp()}));
    await assertFails(getDoc(doc(cl, 'users/ow/ai_reads/r1')));
    await assertSucceeds(getDocs(collection(owner, 'users/ow/ai_reads')));

    // 授權格式限制：有效期不可超過 2 小時、不可已過期、月份格式正確、只限兩個機器人
    await assertFails(setDoc(doc(owner, 'users/ow/ai_grants/chatgpt'), {month: M, expiresAt: later(180), at: serverTimestamp()}));
    await assertFails(setDoc(doc(owner, 'users/ow/ai_grants/chatgpt'), {month: M, expiresAt: later(-1), at: serverTimestamp()}));
    await assertFails(setDoc(doc(owner, 'users/ow/ai_grants/chatgpt'), {month: '2026-13', expiresAt: later(30), at: serverTimestamp()}));
    await assertFails(setDoc(doc(owner, 'users/ow/ai_grants/gemini'), {month: M, expiresAt: later(30), at: serverTimestamp()}));

    // 過期：授權文件仍在，但已過期就拒絕
    await admin(db => setDoc(doc(db, 'users/ow/ai_grants/claude'), {month: M, expiresAt: Timestamp.fromMillis(Date.now() - 1000), at: Timestamp.now()}));
    await assertFails(getDoc(doc(cl, 'users/ow/mon/' + M)));

    // 撤銷：擁有者刪除授權後立即拒絕
    await assertSucceeds(setDoc(doc(owner, 'users/ow/ai_grants/claude'), {month: M, expiresAt: later(30), at: serverTimestamp()}));
    await assertSucceeds(getDoc(doc(cl, 'users/ow/mon/' + M)));
    await assertSucceeds(deleteDoc(doc(owner, 'users/ow/ai_grants/claude')));
    await assertFails(getDoc(doc(cl, 'users/ow/mon/' + M)));

    // ChatGPT 授權只對 ChatGPT 生效
    await assertSucceeds(setDoc(doc(owner, 'users/ow/ai_grants/chatgpt'), {month: OTHER, expiresAt: later(15), at: serverTimestamp()}));
    await assertSucceeds(getDoc(doc(gpt, 'users/ow/mon/' + OTHER)));
    await assertFails(getDoc(doc(cl, 'users/ow/mon/' + OTHER)));

    // 擁有者不受影響；botinfo、inbox、ChatGPT 寫入維持原行為
    for (const m of [M, OTHER]) await assertSucceeds(getDoc(doc(owner, 'users/ow/mon/' + m)));
    await assertSucceeds(getDocs(collection(owner, 'users/ow/mon')));
    await assertSucceeds(getDoc(doc(cl, 'users/ow/kv/botinfo')));
    await assertSucceeds(setDoc(doc(gpt, 'users/ow/mon/' + M), {r: {x: 's'}}));
    await assertFails(setDoc(doc(cl, 'users/ow/mon/' + M), {r: {x: 's'}}));
    await assertSucceeds(setDoc(doc(cl, 'users/ow/inbox/c1'), {kind: 'exp'}));
    await assertFails(setDoc(doc(cl, 'users/ow/inbox/c2'), {kind: 'exp', _ledgerInbox: {state: 'completed'}}));
    await assertFails(getDoc(doc(cl, 'users/ow/inbox/c1')));
  } finally {
    await env.cleanup();
  }
});
