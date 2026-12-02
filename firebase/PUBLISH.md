# 發布 Firestore 規則：機器人可讀當月前 1 個月到後 3 個月

`firebase/firestore.rules` 是草案，**不會自動部署**。正式規則只存在 Firebase 主控台，要由帳本擁有者（或擁有者指示的助理）在主控台發布。**發布前，正式環境維持現行規則**（若之前已發布 v4.0.5 的「按月授權」規則，機器人仍需授權才讀得到；App v4.0.11 起已移除授權介面，所以必須發布本規則才能恢復讀取）。

## 這次改了什麼
- 機器人（Claude、ChatGPT）**不需任何授權**，可隨時 get 台灣時間（伺服器時間＋8 小時）「當月 M 前 1 個月到後 3 個月」的 `mon/{YYYY-MM}`：M-1 到 M+3，共 5 個月。例如 2026-12 可讀 2026-11 ～ 2027-03。
- **範圍外一律拒絕**（例如 2026-10、2027-04）；仍不可列舉（list）、不可刪除。每月 1 日（台灣時間 00:00）視窗自動往後移一個月。
- 移除 `ai_grants`、`ai_reads` 兩個集合與 `grantOk()`／`botGrantOk()`；App 的「AI 讀取授權」區塊同步移除。
- ChatGPT 直接記帳、修改、刪除也只限這 5 個月；範圍外改走收件匣（`inbox`，不受影響）。
- 擁有者（App）不受影響；`kv/botinfo` 讀取、`inbox` 寫入、ChatGPT 的 `r` 欄位寫入權限照舊。

## 發布步驟（可交給 ChatGPT 逐步照做）
1. 打開 [Firebase 主控台](https://console.firebase.google.com/) → 專案 `money-app-54e0d` → **Firestore Database** → **規則** 分頁。
2. **備份**：把編輯器裡的現行規則整份複製，存成文字檔（例如 `firestore-rules-backup-日期.txt`）。回復時要用。
3. **比對，不要整份覆蓋**：把現行規則和 `firebase/firestore.rules` 逐段比對。與本次無關的段落（其他集合、其他欄位驗證）**一律保留原樣**。只做下面三處變更：
   1. 在 `function anyBot(uid)` 之後加入 `validMonth()`、`ym()`、`inWindow()`、`botWindowOk()` 四個函式。若現行規則有 `grantOk()`、`botGrantOk()`，可刪除。
   2. `match /users/{uid}/mon/{month}` 裡，給 Claude／ChatGPT 的 `allow get`（或 `allow read`）整行換成 `allow get: if botWindowOk(uid, month);`。擁有者那行和 ChatGPT 的 `create`／`update` 保持原樣。
   3. 刪除 `match /users/{uid}/ai_grants/{bot}` 與 `match /users/{uid}/ai_reads/{id}` 兩整段（若有）。
4. **換預留位置**（只在主控台填，不要提交到 GitHub）：`OWNER_UID`＝擁有者的 Firebase UID（Authentication → Users），`CHATGPT_BOT_UID`、`CLAUDE_BOT_UID`、`ACTIONS_BOT_UID`＝各機器人帳號的 UID。若現行規則已有這些函式且填好真實 UID，沿用現行的即可。
5. 按 **發布**。編輯器若顯示語法錯誤，不要發布，回到步驟 3 檢查括號與函式名稱。

## 發布後驗證（規則遊樂場）
以今天 2026-12 為例，路徑中的 `<擁有者UID>` 換成真實 UID。

| 步驟 | 遊樂場設定 | 預期 |
|---|---|---|
| A. 當月 | 已驗證、UID＝Claude 機器人，`get /users/<擁有者UID>/mon/2026-12` | **允許** |
| B. 下界 | 同上，`mon/2026-11`（M-1） | **允許** |
| C. 上界 | 同上，`mon/2027-03`（M+3） | **允許** |
| D. 超出下界 | 同上，`mon/2026-10`（M-2） | **拒絕** |
| E. 超出上界 | 同上，`mon/2027-04`（M+4） | **拒絕** |
| F. ChatGPT | UID＝ChatGPT 機器人，A、D 各測一次 | A 允許、D 拒絕 |
| G. 列舉 | UID＝Claude 機器人，`list /users/<擁有者UID>/mon` | **拒絕** |
| H. 擁有者 | UID＝擁有者，`get …/mon/2026-01` | **允許** |

再開 App 確認：通知面板雲端同步「連線正常」、可正常記帳。

## 還原
出問題時，把步驟 2 備份的規則整份貼回編輯器並按 **發布**。App 端不需要改動。

## 本機測試（選用，不碰正式資料）
```bash
npm i firebase-tools @firebase/rules-unit-testing firebase
npx firebase emulators:exec --project demo-ledger-window --only firestore "node --test tests/firebase/bot-window-rules.cjs"
```
`firebase.json` 需把 `firestore.rules` 指到 `firebase/firestore.rules`。測試用假 UID，會自動替換預留位置。涵蓋：M-3／M-2 拒絕、M-1／當月／M+3 允許、M+4／M+5 拒絕、月份格式錯誤、列舉、刪除、他人帳本、動作帳號、擁有者不受限，以及 botinfo、inbox、ChatGPT 寫入維持原行為。
