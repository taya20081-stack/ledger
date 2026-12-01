# v4.0.0 直接記帳整合

## 已驗證

- 既有 Sites 後端可用目前帳戶取得管理權限、Git 原始碼及版本部署。第 27 版增加唯讀權限檢查，既有網址、私人外掛及 Firebase 連線維持可用。
- 正式 Firestore 的既有機器人可讀取目錄並建立收件匣指令。月份文件讀取、月份列舉、收件匣單筆讀取及直接操作回執讀取均回傳 403。按月唯讀的規則已起草，尚待發布。
- ChatGPT 的 Sites 查帳和 Claude Code 的 `scripts/claude-ledger-search.cjs` 均要求指定單日、月份或起迄日，直接查帳只對指定月份逐份執行 get。每次至多 12 個月、顯示最多 5 筆。Claude Code 的查帳程式只存取既有 Firebase，使用既有機器人身分。Claude 對話端仍需接上同一查帳程式並完成線上實測。
- 此分支提供 Sites Worker 可使用的 Firestore REST 交易介面、普通單筆及多分類記帳、精確 metadata／跨月修改、普通單筆刪除標記及查找核心。尚未接到線上 MCP 寫入入口。模擬器可驗證實際交易、原子回執、重送及回讀。

## 授權及整合

1. 先在現行 Firebase 規則加入兩個既有機器人對指定帳本的按月 get 權限。拒絕月份集合 list，保留現有收件匣規則。Firestore 以月份文件為讀取單位，工具依照日期與其他條件篩選回傳結果。
2. 後續直接記帳僅對既有 ChatGPT 機器人增加月份 `r` 欄位建立、更新權限，禁止刪除月份文件。回執限以 ID 取得或建立，禁止列舉、更新與刪除。只允許精確讀取相同 ChatGPT 指令 ID 的收件匣文件。確認 ChatGPT 個別身分後再增加這些權限，Claude 保留按月唯讀及既有收件匣寫入。
3. Worker 呼叫前綁定已驗證的 Sites 呼叫者、既有 Firebase 機器人和擁有者。保留預檢簽章、效期、原始操作資料及防重複識別碼。寫入只選擇單一路徑，超時先以同一參考編號核對回執，禁止同時重新走收件匣。
4. 交易以 `kv/botinfo` 核對帳戶與分類。同一交易內寫入月份欄位與回執，使用 Firebase REST 回讀確認。儲存於 `direct_receipts` 的請求摘要和月份記錄一起用於識別重送。未核對到精確內容回傳未確認狀態。
5. 保留特殊交易既有邏輯。補齊正式 MCP 的搜尋分頁與搜尋輪次限制、整組修改及刪除、外幣、投資、轉帳、折扣、手續費及其回讀驗證，再啟用對應流程。

## 發布驗證

- 在 GitHub 跑 `node --test tests/*.cjs` 及 `python3 -m unittest tests/test_market_data.py`。
- 用 Firebase CLI 執行隔離測試。進入 `tests/firebase/direct-ledger`，執行 `firebase emulators:exec --project demo-ledger-v4 --only firestore "node check.cjs"`。同目錄的規則只用於測試，不得發布至正式專案。
- 在 Sites 驗證帳本關閉時新增、搜尋、修改與刪除。以合成資料驗證同一筆重送、兩台裝置同步、離線舊版資料、跨月刪除標記、空白名稱、單分項清除商家、帳本隔離及 Claude 相容。正式帳本不放入測試交易。
- 確認現有未完成指令的結果，避免重新送出。通過驗證後更新 `APP_VER` 和 `sw.js`，再發布 App v4.0.0。
