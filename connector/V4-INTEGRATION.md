# v4.0.0 直接記帳整合

## 已驗證

- 既有 Sites 後端可用目前帳戶取得管理權限、Git 原始碼及版本部署。第 27 版增加唯讀權限檢查，既有網址、私人外掛及 Firebase 連線維持可用。
- Firestore 規則：兩個既有機器人可隨時 get 台灣時間當月前 1 個月到後 3 個月（M-1 ~ M+3，共 5 個月）的月份文件，範圍外拒絕，不需 App 授權（規則草案見 `firebase/firestore.rules`，尚待使用者發布）。ChatGPT 直接記帳的交易與回讀同樣只限這 5 個月，範圍外改走收件匣。
- ChatGPT 的 Sites 查帳和 Claude Code 的 `scripts/claude-ledger-search.cjs` 均要求指定單日、月份或起迄日，直接查帳只對指定月份逐份執行 get。Claude Code 查帳每次最多查 5 個月（限當月前 1 個月到後 3 個月），顯示最多 5 筆。Claude Code 的查帳程式只存取既有 Firebase，使用既有機器人身分。Claude 對話端仍需接上同一查帳程式並完成線上實測。
- 此分支提供 Sites Worker 可使用的 Firestore REST 交易介面、普通單筆及多分類記帳、精確 metadata／跨月修改、普通單筆刪除標記及查找核心。Sites 第 31 版啟用 `prepare_direct_ledger_change` 和 `apply_direct_ledger_change`，含預檢、效期、防重與寫後確認。正式連線確認查帳及回執讀取權限，完整寫入以隔離模擬器驗證。

## 授權及整合

1. 正式 Firebase 已加入兩個既有機器人對指定帳本的按月 get 權限。拒絕月份集合 list，保留現有收件匣規則。Firestore 以月份文件為讀取單位，工具依照日期與其他條件篩選回傳結果。
2. 直接記帳僅對既有 ChatGPT 機器人增加月份 `r` 欄位建立、更新權限，禁止刪除月份文件。回執限以 ID 取得或建立，禁止列舉、更新與刪除。只允許精確讀取相同 ChatGPT 指令 ID 的收件匣文件。已核對 ChatGPT 與 Claude 身分，Claude 保留按月唯讀及既有收件匣寫入。
3. Worker 呼叫前綁定已驗證的 Sites 呼叫者、既有 Firebase 機器人和擁有者。保留預檢簽章、效期、原始操作資料及防重複識別碼。寫入只選擇單一路徑，超時先以同一參考編號核對回執，禁止同時重新走收件匣。
4. 交易以 `kv/botinfo` 核對帳戶與分類。同一交易內寫入月份欄位與回執，使用 Firebase REST 回讀確認。儲存於 `direct_receipts` 的請求摘要和月份記錄一起用於識別重送。未核對到精確內容回傳未確認狀態。
5. 需換算外幣、計算海外手續費、處理無成交基準的投資、轉帳及其他成組操作時，沿用各自既有流程。

## 正式寫入權限修正

正式環境使用同一個 Firebase Auth 機器人身分可讀取帳本，但舊版在 `beginTransaction` 被拒絕。Sites 第 33 版改用讀取文件版本後的一次原子 `commit`。提交會確認月份版本、回執不存在、帳戶分類目錄未變更，以及同一個收件匣指令尚未建立。逐階段回傳錯誤代碼，避免顯示憑證或私有帳本資料。

已通過正式寫入與獨立回讀。隔離測試另覆蓋寫入回應遺失後重送、同識別碼收件匣競爭、跨月、清除商家、空白名稱應收及應付款。此修正沿用現行 Firebase 規則與 Spark 方案。

## 金額修改與多品項驗證

- 用正式查帳回傳的 `record_id`、`record_version`、日期、時間、帳戶與原金額定位交易。直接預檢將 `record_version` 對應核心 `version`，將正值 `changes.amount` 對應 `m`，儲存時保留原金額正負號。
- 週期交易只改指定發生項目，保留其 ID、群組及其他欄位，且不修改週期範本、其他發生項目或月份。遇到版本衝突重新查詢，並再次確認欲修改的欄位。
- 已有原始成交金額與股數的買入交易，沿用原成交單價換算。台股取整數，美股取五位小數。帳目保留原始成交基準，直接查帳回傳依新金額換算的股數。缺少原始成交基準的舊股票交易需走既有 App 收盤價流程。
- 直接與收件匣多品項的外層名稱都接受空字串，小項名稱必填。商家及專案可空，分項專案填在各自的小項內。App v4.0.2 接受大項空白的收件匣指令。
- 寫入前先列確認表，收到 OK 才套用。同一操作保留同一參考編號及核准，只有正式帳目回讀吻合才回報 `applied`／`verified: true`。收件匣的 `queued`／`pending` 只代表等待處理。

## 發布驗證

- 在 GitHub 跑 `node --test tests/*.cjs` 及 `python3 -m unittest tests/test_market_data.py`。
- 用 Firebase CLI 執行隔離測試。進入 `tests/firebase/direct-ledger`，執行 `firebase emulators:exec --project demo-ledger-v4 --only firestore "node check.cjs"`。同目錄的規則只用於測試，不得發布至正式專案。
- 在 Sites 驗證帳本關閉時新增、搜尋、修改與刪除。以合成資料驗證同一筆重送、兩台裝置同步、離線舊版資料、跨月刪除標記、空白名稱、單分項清除商家、帳本隔離及 Claude 相容。正式帳本不放入測試交易。
- 確認現有未完成指令的結果，避免重新送出。通過驗證後更新 `APP_VER` 和 `sw.js`，再發布對應 App 版本。
