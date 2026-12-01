# 發布 Firestore 規則：機器人只能讀當月與上月

`firebase/firestore.rules` 是草案，**不會自動部署**。正式規則只存在 Firebase 主控台，所以只有你可以發布。

## 發布前先知道
- 機器人（Claude、ChatGPT）改成只能 get 台灣時間的「當月與上月」`mon/{YYYY-MM}`。更早的月份讀不到。
- 連帶影響：ChatGPT 直接修改或刪除「兩個月以前」的記錄會失敗（它得先讀該月份）。需要改舊帳時，請在 App 手動修改。
- 擁有者（你的 App）不受影響，仍可讀寫全部月份。
- 草案裡有 4 個預留位置：`OWNER_UID`、`CHATGPT_BOT_UID`、`CLAUDE_BOT_UID`、`ACTIONS_BOT_UID`。沒換成真實 UID 時，機器人會被擋住，App 不受影響。

## 步驟
1. 打開 [Firebase 主控台](https://console.firebase.google.com/) → 專案 `money-app-54e0d` → **Firestore Database** → **規則** 分頁。
2. 先把現行規則整份複製存檔備份（回復時用）。
3. 把現行規則和 `firebase/firestore.rules` 逐段比對。**若兩者不同，以現行規則為準**，只把 `match /users/{uid}/mon/{month}` 裡的機器人 `allow get` 改成草案的版本，並一併加入 `twNow()`、`ym()`、`inWindow()` 三個函式。
4. 把四個預留位置換成真實 UID：
   - `OWNER_UID`：你自己的 Firebase 使用者 UID（Authentication → Users）。
   - `CHATGPT_BOT_UID`、`CLAUDE_BOT_UID`、`ACTIONS_BOT_UID`：各機器人帳號的 UID；若 GitHub Actions 與其中一個是同一個帳號，填同一個值。
   - 只在主控台的編輯器裡填，不要提交進 repo。
5. 按 **規則遊樂場**，用機器人身分模擬 get：
   - `/users/<你的UID>/mon/<當月>` 應該通過。
   - `/users/<你的UID>/mon/<三個月前>` 應該被拒絕。
6. 按 **發布**。
7. 在 Claude Code 環境用查帳腳本實測：查當月應成功，查三個月前應回 `date_out_of_window`。App 開啟後同步正常、通知面板雲端狀態為「連線正常」，代表擁有者路徑沒受影響。
8. 出問題時，把步驟 2 備份的規則貼回並發布即可還原。

## 本機測試（選用，不碰正式資料）
```bash
npm i firebase-tools @firebase/rules-unit-testing firebase
npx firebase emulators:exec --project demo-ledger-window --only firestore "node tests/firebase/bot-window-rules.cjs"
```
`firebase.json` 需把 `firestore.rules` 指到 `firebase/firestore.rules`。測試用假 UID，會自動替換預留位置。
