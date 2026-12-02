# 發布 Firestore 規則：AI 按月授權讀取

`firebase/firestore.rules` 是草案，**不會自動部署**。正式規則只存在 Firebase 主控台，要由帳本擁有者（或擁有者指示的助理）在主控台發布。**發布前，正式環境維持舊規則**：App 的授權按鈕會顯示「Firestore 規則尚未發布授權段落」，機器人的讀取範圍也還是舊的。

## 這次改了什麼
- 機器人（Claude、ChatGPT）平時**讀不到任何** `mon/{YYYY-MM}`。
- 只有擁有者在 App「通知」面板的「AI 讀取授權」選機器人、月份、有效時間（15／30／60 分鐘）後，該機器人才可在有效期內 get 那一個月份。撤銷＝刪除授權，立即生效。
- 新增兩個集合：`ai_grants/{claude|chatgpt}`（授權，只有擁有者可寫）、`ai_reads/{id}`（讀取紀錄，機器人在授權內只能新增）。
- 連帶影響：ChatGPT 直接記帳、修改、刪除都要先讀月份文件，**未授權該月時會失敗**，需改走收件匣（`inbox`，不受影響）。
- 擁有者（App）不受影響；`kv/botinfo` 讀取、`inbox` 寫入、ChatGPT 的 `r` 欄位寫入權限照舊。

## 發布步驟（可交給 ChatGPT 逐步照做）
1. 打開 [Firebase 主控台](https://console.firebase.google.com/) → 專案 `money-app-54e0d` → **Firestore Database** → **規則** 分頁。
2. **備份**：把編輯器裡的現行規則整份複製，存成文字檔（例如 `firestore-rules-backup-日期.txt`）。回復時要用。
3. **比對，不要整份覆蓋**：把現行規則和 `firebase/firestore.rules` 逐段比對。現行規則中與本次無關的段落（例如其他集合、其他欄位驗證）**一律保留原樣**。只做下面四處變更：
   1. 在 `function anyBot(uid)` 之後加入 `validMonth()`、`grantOk()`、`botGrantOk()` 三個函式。若現行規則有舊草案的 `twNow()`、`ym()`、`inWindow()`，可刪除。
   2. `match /users/{uid}/mon/{month}` 裡，給 Claude／ChatGPT 的 `allow get`（或 `allow read`）整行換成 `allow get: if botGrantOk(uid, month);`。擁有者那行和 ChatGPT 的 `create`／`update` 保持原樣。
   3. 新增 `match /users/{uid}/ai_grants/{bot} { … }` 整段。
   4. 新增 `match /users/{uid}/ai_reads/{id} { … }` 整段。
4. **換預留位置**（只在主控台填，不要提交到 GitHub）：`OWNER_UID`＝擁有者的 Firebase UID（Authentication → Users），`CHATGPT_BOT_UID`、`CLAUDE_BOT_UID`、`ACTIONS_BOT_UID`＝各機器人帳號的 UID。若現行規則已有這些函式且填好真實 UID，沿用現行的即可。
5. 按 **發布**。編輯器若顯示語法錯誤，不要發布，回到步驟 3 檢查括號與函式名稱。

## 發布後驗證（規則遊樂場）
規則遊樂場會讀正式資料，所以要先在 App 建立授權再測。路徑中的 `<擁有者UID>` 換成真實 UID，月份以 2026-11 為例。

| 步驟 | 遊樂場設定 | 預期 |
|---|---|---|
| A. 尚未授權 | 已驗證、UID＝Claude 機器人，`get /users/<擁有者UID>/mon/2026-11` | **拒絕** |
| B. 在 App 授權 Claude 讀 2026-11、15 分鐘 | 同 A | **允許** |
| C. 別的月份 | UID＝Claude 機器人，`get …/mon/2026-10` | **拒絕** |
| D. 別的機器人 | UID＝ChatGPT 機器人，`get …/mon/2026-11` | **拒絕** |
| E. 列舉 | UID＝Claude 機器人，`list /users/<擁有者UID>/mon` | **拒絕** |
| F. 擁有者 | UID＝擁有者，`get …/mon/2026-10` | **允許** |
| G. 撤銷或過期 | 在 App 按「撤銷」（或等 15 分鐘過期）後重做 B | **拒絕** |

再開 App 確認：通知面板雲端同步「連線正常」、可正常記帳；「AI 讀取授權」可授權與撤銷，不再顯示「規則尚未發布」。

## 還原
出問題時，把步驟 2 備份的規則整份貼回編輯器並按 **發布**。App 端不需要改動；授權按鈕只會再顯示「規則尚未發布」。

## 本機測試（選用，不碰正式資料）
```bash
npm i firebase-tools @firebase/rules-unit-testing firebase
npx firebase emulators:exec --project demo-ledger-grant --only firestore "node --test tests/firebase/bot-grant-rules.cjs"
```
`firebase.json` 需把 `firestore.rules` 指到 `firebase/firestore.rules`。測試用假 UID，會自動替換預留位置。涵蓋：未授權、授權內、別月、別的機器人、列舉、刪除、過期、撤銷、授權格式（上限 2 小時、月份格式、只限兩個機器人）、讀取紀錄冒名，以及擁有者、botinfo、inbox、ChatGPT 寫入維持原行為。
