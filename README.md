# 存摺記帳

個人記帳 PWA（繁體中文），支援多帳戶、多幣別、預算、分期、週期帳與統計。純前端、無後端伺服器，資料存在裝置的 IndexedDB，選擇性同步到 Firebase（Firestore + Auth）。

**網址：** https://taya20081-stack.github.io/ledger/

## 功能

- 多帳戶（現金、銀行、電子支付、信用卡、外幣、投資、其他）、多幣別，自動換算台幣淨資產
- 分類／子類別管理，支援拖曳排序
- 預算、週期帳（日／週／月／年）、分期付款
- 專案（可把記錄分組到一個專案，如「出國旅遊」「裝潢」），支援拖曳排序
- 股票／黃金／外匯市值（GitHub Actions 自動更新收盤價、金價、匯率；台灣國定假日與週末略過，只保留週六的補抓排程，見下方「自動更新排程」）
- 應收應付款項、存錢目標
- **互動式統計圖表**：統計頁的環形圖（加粗環）把分類名稱與占比放進色塊：占比 ≥10% 放環內、5%～10% 放環外並以引線連到色塊、<5% 不顯示文字；下方「明細」預設摺疊，展開狀態記在本機。環形圖可直接點扇形（或下方圖例列）進入該分類／帳戶／專案／名稱／商家的明細，返回後保留原本的期間與收支設定（下鑽頁也可點圓心「‹ 返回」回上一層）；「近 12 個月」等收支折線圖和「淨資產走勢」可用手指按住左右滑動（或滑鼠移過），顯示該日／該月的支出、收入、結餘，以及與前一日／週／月／季／年相比的增減；淨資產走勢顯示該月底淨資產與「比前一月底」的增減，放開即隱藏。
- 掃發票 QR Code 自動記帳、Apple Pay 捷徑自動記帳（既有捷徑可繼續入帳，更多選單隱藏入口）
- 推播提醒（繳款日、扣款前一天）
- 雲端同步（Firebase），離線也能用，恢復連線後自動同步
- **通知面板「最近修改的五筆紀錄」**：首頁右上鈴鐺只列出 AI（Claude／ChatGPT）最近新增、修改、刪除的五筆（手動與捷徑不列），顯示時間、來源、動作、日期、品名、金額、帳戶與處理狀態（processing／completed／invalid／review）；多品項合併項目只算一筆。紀錄只存在這台裝置（本機 KV `actlog`，最多 30 筆，不同步），週期規則自動新增的記錄不列入，但 AI 對週期記錄的修改／刪除會列入。AI 寫入的記錄與刪除標記會帶 `ae`（最後修改的 AI），別台裝置經雲端同步收到時也會列入（只看近 3 天、首次整批同步不列）；手動修改會清掉 `ae`。通知頁底部「雲端同步」區塊最後一行顯示 App 版本。點任一筆會關閉通知並跳到首頁該日期：單筆高亮、多類別合併項目開啟合併明細，未入帳的未來日期也能跳；已刪除的跳到原日期並提示「此筆已刪除」，尚未寫入的 ChatGPT 指令提示「尚未寫入帳本」（v4.0.6 前的舊紀錄以日期＋品名比對）。「最近修改」與「AI 讀取授權」標題可點擊摺疊，狀態只存在這台裝置（localStorage `notifFold`），預設最近紀錄展開、AI 授權表單收合（目前授權狀態仍顯示）。
- **ChatGPT 直接記帳**：指定日期查帳，普通單筆或多分類新增，以及符合條件的單筆修改與刪除可以直接經既有後端執行。詳見 [v4.0.0 直接記帳](connector/V4-INTEGRATION.md)。
- **Claude 對話記帳**：跟 Claude 說「午餐 120 元 現金」就能自動記帳（見下方「Claude 收件匣」）

## 開發

介面開發與操作流程驗證以 iPhone 16 Pro 為基準。模擬尺寸與驗證項目見 [手機 UI／UX 開發規範](AGENTS.md)。

沒有建置流程，`index.html` 就是整個 App（inline `<script>`，約 5,800 行）。

```bash
# 語法檢查（抽出 inline <script>，用 node 檢查）
python3 -c "import re;s=open('index.html',encoding='utf-8').read();open('/tmp/app.js','w').write('\n;\n'.join(re.findall(r'<script(?![^>]*src)[^>]*>(.*?)</script>',s,re.S)))" && node --check /tmp/app.js
```

本機寫入與收件匣測試使用記憶體模擬資料，可執行 `node --test tests/local-writes.test.cjs`。直接記帳與查帳測試為 `node --test tests/v4-*.test.cjs tests/claude-ledger-search.test.cjs`（GitHub Actions 的 `v4-direct-tests.yml` 也會跑）。牌價、匯率與 Git 推送測試可執行 `python3 -m unittest discover -s tests -p "test_*.py"`。Firestore 規則測試需要 Firebase Emulator，見 [firebase/PUBLISH.md](firebase/PUBLISH.md)。

若已安裝 Playwright 與 Chromium，可執行 `python3 tests/browser_upgrade.py`，在僅使用測試資料的本機網站驗證快取升級與 IndexedDB 交易中止。

每次改版請見 `CLAUDE.md` 的「Release convention」（版本號目前為 v4.0.N，需同時更新 `index.html` 的 `APP_VER` 與 `sw.js` 的快取名稱）。架構細節（state、cloud sync、GitHub Actions）也都寫在 `CLAUDE.md`。

## 自動更新排程（GitHub Actions）

- `prices.yml`：台灣收盤價（平日 14:10、17:40，台北時間）、20:30 補抓金價與匯率、週二至週六 06:30 美股收盤價、週六 09:10 補抓臺銀黃金。
- `rates.yml`：臺銀匯率，平日 16:35，另每天 00:05 補抓一次（週日 00:05 無新資料，略過）。
- `scripts/skip_today.sh` 判斷是否略過：台灣國定假日（`scripts/tw-holidays.txt`，需每年補上）一律略過；週六、週日只執行上述補抓排程，其餘略過。手動觸發（`workflow_dispatch`）的台灣收盤價需勾選 `refresh_taiwan`。

## Claude 直寫帳本（不必開 App）

`node scripts/claude-ledger-write.cjs` 從標準輸入讀 JSON，直接寫入月份文件並回讀確認，只有回 `applied` 才算寫入。需先在 Firebase 發布 Claude 寫入規則；未發布時回 `permission_denied`，什麼都不會寫，改走下方收件匣。

```json
{"operation":"create","kind":"exp","date":"2026-12-24","time":"12:30","reference":"claude_<36 個十六進位字元>","currency":"TWD","account":"<帳戶 id>","amount":110,
 "merchant":"商家","project":"","items":[{"account":"<帳戶 id>","amount":110,"name":"午餐","category":"飲食","subcategory":"午餐"}]}
```

- `reference` 用 `claude_$(openssl rand -hex 18)` 產生；結果不明（`unconfirmed`、`committed_unverified`）時只能用同一個 `reference` 重跑，不可另送收件匣。
- `edit`／`delete`：`{"operation":"edit","reference":…,"target":{"dt","tm","a","amount","id","t","c","s","n"},"changes":{"m":269}}`。
- 支出／收入：單筆與多分類新增。外幣消費把 `currency` 填消費幣別並加 `"fxRate"`（1 原幣＝幾帳戶幣，可取 rates.json）；折扣明細在品項加 `"discount":true`（金額填正數，`amount` 填折後實付）。投資買入在品項加 `"shares":股數`；股票賣出照收入記，名稱寫「代號 名稱 10股」。
- 海外手續費：信用卡在海外店家清單消費自動加 1.5%；`"overseas":true` 強制加、`false` 不加。
- 轉帳／換匯：`{"operation":"create","kind":"transfer","reference":…,"date","time","from":"<帳戶 id>","to":"<帳戶 id>","amount":3000,"fee":15}`；不同幣別加 `"toAmount"`。
- 分期：`{"operation":"create","kind":"installment","reference":…,"date":"本次第一期日期","account","amount":每期金額,"count":總期數,"start":本次期數,"total":總額,"name","category","subcategory","merchant","project"}`。可寫範圍內的期數立即入帳，同時放一份收件匣指令；App 打開時補齊其餘期數並建立分期，不會重複。
- 改分類或帳戶：`"changes":{"c","s","a"}`（帳戶限同幣別）。
- 修改：單筆（同上）與轉帳（兩側一起改金額、日期、時間、名稱）。刪除：單筆、轉帳兩側、同一天的整組多分類。
- 限台灣時間當月前 1 個月到後 3 個月。
- 仍走收件匣（App 打開才生效）：週期、餘額調整、持股指令、改名／分類等設定。
- 月度彙總 `sum/` 由 App 下次變動該月時重算，直寫當下不更新。

### 週期、餘額、持股、改名、舊紀錄（`operation:"app"`）

```json
{"operation":"app","reference":"claude_<36 個十六進位字元>","command":{"kind":"bal","a":"<帳戶 id>","amt":8000,"dt":"2026-12-24","tm":"12:00"}}
```

- `command` 就是原本的收件匣指令（欄位見上方指令表）。支援 `exp`／`inc`（含 `rep` 週期）、`updrule`、`delrule`、`bal`、`hold`、`gold`、`rensub`、`rename_all`、`rename_shop`、`renproj`、`mvproj`、`clrshop`、`osshop`、`edit`、`del`（任何月份）。
- 做法：讀整本帳本，在背景 Chrome 執行 App 本身的邏輯（需要 `/usr/bin/google-chrome` 或 `LEDGER_CHROMIUM`，Node 22），一次提交並回讀。讀過的文件被改過就整批重算。
- 寫入前把會覆蓋的原值存到 `LEDGER_BACKUP_DIR`（預設 `/mnt/project-files/ledger-backup/`）。
- 回 `rejected`（看 `reason`、`messages`）、`no_change`、`needs_app` 代表什麼都沒寫。`committed_unverified`／`unconfirmed` 只能同一 `reference` 重跑。
- 設定資料是整份覆寫：App 同時離線修改同一份設定時，時間較晚者覆蓋另一方。分類清單（`catalog`）要 App 開啟後才更新。
- 需要 2026-12-24c 版雲端規則（兩個機器人可讀寫全部月份與週期、分類、範本、偏好設定；帳戶只讀）；該版也取代下文的 5 個月視窗。

## Claude 收件匣（`users/{uid}/inbox/{id}`）

Claude 修改帳務時，只能把「指令」寫成一份 Firestore 文件到收件匣（收件匣本身只寫不讀）；Claude Code 環境另可用唯讀查帳腳本讀**台灣時間當月 M 前 1 個月到後 3 個月（M-1 ~ M+3）**（見下方「機器人讀取範圍」），餘額仍讀不到；App 會在本機寫入完成且雲端同步確認後，嘗試刪除已處理的文件。欄位用 `stringValue`／`doubleValue`。

### 處理順序
App（v5.0.77 起）依指令文件的建立時間（Firestore `createTime`）處理，`mvproj` 固定最後。所以新增之後可以直接接著送 `edit`／`del`，不必等 App 開啟。查不到建立時間時，`edit`／`del`／`updrule`／`delrule`／轉帳時間更正排在其他指令之後。

### 共同欄位
`kind` 決定指令種類；其餘欄位視 `kind` 而定，詳見下表。

### 指令一覽

| kind | 必填欄位 | 選填欄位 | 說明 |
|---|---|---|---|
| `exp` / `inc` | `amt`、`a` | `n` `c` `s` `sh` `p` `fee` `cu` `dt` `tm` `rep` `iv` `md` `cnt` `sno` `wk` `sp` `inv` `ocr` | 新增一筆支出／收入；`rep` 存在時改成建立週期規則（`dt` 為起始日）；`sp` 是 JSON 陣列 `[{c,s,amt,n}]`（≥2 項）做同一張收據的分項，整張的 `n` 存為各分項的 `gn`（首頁顯示名稱）；`inv` 發票號碼（`AB12345678`，可含連字號）；`ocr` 截圖辨識原文（App 只存前 2,000 字，記錄標為來源截圖、待對帳）。舊版 App 會忽略這兩個欄位 |
| `stock_buy` | `amt`、`a`、`n`、`c`、`s`、`hsq` | 其他單筆支出欄位 | 記錄帶股票代號與成交股數的單筆買入。股數與買入金額共同保存，之後改金額時，先改帳目，等交易日收盤價可用且到了隔日，再依原成交單價重算股數。 |
| `revise_record`（精確修改） | `exact: 1`、`body`、`sig`、`dt`、`n: ""` | — | ChatGPT 簽章指令依原交易 ID 或完整原始條件更新原記錄。App 在 Firestore 確認修改後寫入加密回報，保留原交易 ID 與指令 ID。 |
| `edit_match` | `dt`、`a`、`c`、`amt`、`names` | — | ChatGPT 金額修改。以日期、帳戶 ID、主分類及 JSON 候選名稱比對既有收支，恰好一筆才更新。完成指令會保留以防重送。 |
| `edit` / `del` | `dt`、`n`（或改用 `rid`／`gid`，見下） | `tm` `a` `oamt`、（edit 專屬）`nn` `amt` `c` `s` `sh` `p` `fee` `na` `ndt` `ntm` | 用 `dt`+`n`（可加 `tm`/`a`/`oamt` 縮小範圍）找「恰好一筆」記錄來改名／修改／刪除；找到 0 筆或多筆都不會變動。多類別（`sp`、共用 `g`）整筆：`n` 填 App 顯示的群組名稱或送出時的整張 `n`（存於各分項 `gn`），`oamt` 比對整組金額；`del` 刪整組，`edit` 只能改 `nn`（寫入 `gn`）`sh` `p` `na` `ndt` `ntm`，金額／類別請用分項名稱個別修改。**以 ID 指定**：帶 `rid`（單筆記錄 id）或 `gid`（整組，對應記錄欄位 `g`）時不需 `dt`／`n`，兩者擇一；只限支出／收入、非轉帳成對記錄；找不到（0 筆）即為無效指令不變動；`gid` 的 `edit` 規則同多類別整筆 |
| `inst` | `n` `amt` `cnt` `a` `dt` | `sno` `c` `s` `sh` `p` `tot` `rate` `tm` | 分期付款（單筆合併金額，不拆本金／利息），`sno` 可從某一期開始建（接續舊分期） |
| `transfer` | `a`（轉出帳戶 ID）、`a2`（轉入帳戶 ID）、`amt`、`cu`、`dt`、`tm` | `ntm`（更正時間） | **帳戶間轉帳**：App 一次寫入成對的「轉出」「轉入」。帳戶 ID 取自 `kv/botinfo` 的 `accts[].id`（不是名稱），兩帳戶須同幣別且未封存。除上列欄位外不得帶其他欄位，否則整筆標為無效 |
| `bal` | `a`、`amt`（目標餘額，帳戶幣別） | `dt` `tm`（預設現在）`n`（預設「餘額調整」） | **調整餘額**：App 計算該帳戶在 `dt`/`tm` 當下的實際餘額，與 `amt` 的差額記一筆「餘額調整」，差額為 0 就不記。機器人讀不到餘額，`amt` 必須是「目標餘額」本身，不能是差額 |
| `updrule` | `n` | `wk`（'prev'/'next'/''）、`nn` `p`、`amt`（新金額，無分項規則）、`sp`（JSON 字串 `[{n 或 s, amt}]`，分項規則只改金額）、`oamt`（舊金額，縮小範圍）、`cnt`（總次數，含已繳期數；有總次數的週期支出會把未到期還款算進負債）、`ov`（JSON 字串 `{"84":29886}`，指定某一期的金額，期數＝第幾期含已繳） | 修改週期規則（遇假日調整，或改名稱／備註／金額）。改金額**只影響之後新產生的紀錄**：日期 ≤ 今天的已入帳紀錄不動，未到期的預排紀錄會刪除並依新金額重產；`amt`／`sp` 對不到唯一規則或唯一分項、金額非正數時不變動，指令保留並顯示「收件匣指令資料有誤」；同名多筆時優先取仍在執行的週期 |
| `delrule` | `n`（可逗號分隔多個） | — | 刪除週期規則（只刪由 Claude 建立、且未到期的記錄） |
| `rensub` | `k`（exp/inc）、`c`、`s`、`ns` | — | 子類別改名，連同所有記錄與週期規則一起更新 |
| `rename_all` | `n`（舊名稱）、`nn`（新名稱） | — | 全部記錄（不限日期、含週期規則與範本）名稱 `n` 完全相符者改名，只改名稱不動金額；0 筆也算完成 |
| `rename_shop` | `n`（舊商家名，可逗號分隔多種寫法）、`nn`（新商家名） | — | 全部記錄（含週期、範本）商家欄整個名稱相符（可帶分店名）者改名，之後新增的也套用；改前覆蓋雲端備份；反向送一次即可復原寫法 |
| `clrshop` | `n`（商家，可逗號分隔、可用 `*` 萬用字元） | — | 清空符合的商家名稱（記錄保留，可在搜尋頁復原） |
| `osshop` | `n`（商家，可逗號分隔） | `rm`（'1' = 移除） | 加入／移除「海外店家」清單 |
| `mvproj` | `o`（舊專案名）、`nv`（新專案名） | `d1` `d2`（日期區間） | 把某個日期區間的記錄搬到另一個專案 |
| `renproj` | `o`（舊名）、`nv`（新名） | — | 整個專案改名 |
| `hold` | `n`（代號）、`sh`（股數） | `pf`（組合，預設「我的」）`cu` `rm`（'1' = 刪除） | 新增／更新／刪除持股 |
| `gold` | `q`（數量） | `u`（'錢'/'兩'/'克'，預設「錢」） | 設定黃金持有量 |
| `px` | — | — | 美股收盤價（只由 GitHub Actions 寫入，使用者看不到也不應手動送） |
| `src:'ap'` | — | — | Apple Pay 捷徑自動記帳用 |

**賣股自動扣股數**（v5.0.88）：`inc`、`s`＝「股票出售」、`n`＝「代號名稱 N股」（如 `9999測試ETF 10股`），App 會扣該檔持股；沒寫股數就用金額 ÷ 當日收盤價推估（隔日扣）。`dt` 早於 2026-12-24 的紀錄不回溯。

新增指令種類時要同步更新三個地方：`index.html` 裡 `processInbox()` 上方的協定註解、本節，以及「記帳」skill 的 inbox 欄位說明。

### 給 AI 的共通規則
同一次消費的多筆紀錄必須合併成單一多類別項目（`sp` 單一指令，或多份指令帶相同 `gid`，App 以共用 `g` 合併顯示）。完整規則見 [ai-rules.md](ai-rules.md)，網址 https://taya20081-stack.github.io/ledger/ai-rules.md 。`exp`／`inc` 的選填欄位另有 `gid`。

### 給 Claude 的注意事項
- 收件匣對機器人是只寫不讀，無法回讀指令狀態；是否成功以 HTTP 200 與使用者 App 畫面為準。要核對記錄，可直接用查帳工具讀（限當月前 1 個月到後 3 個月，不需授權）；範圍外回 `date_out_of_window`，請使用者在 App 確認。
- 新增記錄由文件 ID 衍生，分期各期使用 `ib_<docId>_i<期數>`。每筆新指令使用新文件 ID。
- 執行前先用 Firestore 交易將指令標為 `processing`。確認雲端同步後標為 `completed`，再嘗試刪除。已知無效的指令標為 `invalid`，寫入結果不明的指令標為 `review` 或保留 `processing`。
- 若 App 在結果確認前中斷，其他裝置會保留原指令供核對。核對時先確認雲端與原裝置有哪些資料已寫入，再處理缺漏部分。原指令的保護標記應保留到核對完成。
- 分類、帳戶只能從 `kv/botinfo` 讀到的清單裡選，不可自創。
- 不要把使用者的持股、金額寫進公開位置（這個 repo 的任何檔案）。


### ChatGPT 多分類收據

一張收據應只使用一次 ChatGPT 分項工具。工具先合併同品項，再套用商品折扣及按原價比例分攤整筆折抵，送出一份 `exp` 或 `inc` 指令。它沿用 `sp` JSON 陣列，並附上 `spv: 1` 與可選的 `inv` 發票號碼。分項加總須等於 `amt`，折扣後為零的商品可保留。無效指令留待核對。

整筆名稱、商家和專案可留白。各品項名稱必填，個別專案可用分項 `p`，並維持單一群組。空白大項的收件匣指令由 App v4.0.2 起支援。

App 沿用原有群組存放與同步，日常帳目顯示一筆，分析與餘額以各分項金額合計。 多分項交易的總覽名稱留空，品名填在各分項的 `n`，商家仍填 `sh`。若現有海外交易設定自動產生手續費，手續費以「海外交易手續費」分項併入該筆交易。新版會保留 ChatGPT 分項的完成指令，作為識別碼的去重憑證。請更新會處理收件匣的裝置，舊版可能清掉該憑證。 `split_probe` 只驗證資料，不產生帳目。

原始新增指令已確認進入 `review` 時，可要求補登。收件匣另以固定識別碼寫入 `split_recover`（`target` 為原指令 ID），App 重新讀取並驗證原件。補登沿用原分項與群組識別碼，查到既有或已刪除的分項便略過。

`attach_to_split` 可將同日、同幣別的既有單筆支出加入指定的多品項群組。App 以原帳戶、品名、日期、時間與金額定位來源，並保留原帳戶與時間。

### 帳戶轉帳（Claude 與 ChatGPT）

Claude 直接把 `transfer` 文件寫進收件匣（自動文件 ID 即可），欄位如上表；App 處理完會刪除指令，重送由 `ib_<docId>_out`／`_in` 記錄 ID 去重，記錄來源標記為 `claude`。以下為 ChatGPT 的流程：

使用 `prepare_ledger_transfer` 核對兩個既有帳戶，再以 `enqueue_ledger_transfer` 提交同一份預檢。單一 `transfer` 文件包含 `a`（轉出帳戶 ID）、`a2`（轉入帳戶 ID）、`amt`、`cu`、`dt`、`tm`。兩個帳戶須為同一幣別。App 一次寫入成對的轉出與轉入，沿用手動轉帳的格式，並保留完成指令以防重複入帳。更正時間時另帶 `ntm`（新時間），App 以原日期、原時間、帳戶與金額找出唯一一組轉帳，再同時更新兩側。

### 通知中的記帳來源

Claude 與 ChatGPT 沿用同一個 Firestore 收件匣。通知保留兩個來源名稱，顯示 App 與共用收件匣的連線狀態。

ChatGPT 的文件 ID 採用 `chatgpt_` 加 36 位小寫十六進位字元。新入帳記錄的來源標記為 `chatgpt`。舊版已入帳的 ChatGPT 指令仍可透過記錄 ID 識別，現有記錄無須修改。Apple Pay 和股價更新不列入兩者的狀態。

#### 無效指令的回饋

App 保留已判定無效的原指令與 `_ledgerInbox.state=invalid`，不再次執行。ChatGPT 的連線服務以原 reference 讀回這個狀態，不需要列出收件匣或讀取原指令內容。收到 `invalid` 要回讀目標帳目、釐清條件後再預檢；`review` 要先確認原操作結果，不能重送。收到 `completed` 也應直接核對目標帳目。這不改變 Claude 原有的讀取權限。

### 收件匣規則與升級順序

以 [收件匣規則測試範例](tests/firebase/inbox.test.rules) 的 `validInboxTransition()` 為草案，將擁有者的狀態更新規則合併到現行 Firestore 規則。保留目前已核准的指令建立者，並在每個建立路徑禁止自帶 `_ledgerInbox`。檢查是否有其他重疊的 `allow update` 規則會放寬這項限制。測試範例包含假帳號，僅用於 Emulator。

上線前暫停送入收件匣指令，在測試專案驗證合併後的規則，再安排正式規則與 App 的升級。正式恢復收件匣前，確認會收件的裝置都已升級，並關閉舊版分頁。舊版 App 會直接執行指令，因此混用版本時無法靠新標記阻止重跑。

可在已啟動的 Firestore Emulator 執行 `node tests/firebase/inbox-rules.cjs`。測試需要 `@firebase/rules-unit-testing` 與 Firebase JS SDK，並透過 `FIRESTORE_EMULATOR_HOST` 指向本機。測試專案 ID 為 `demo-ledger-inbox`。

### 機器人讀取範圍

Claude 與 ChatGPT 使用各自的 Firebase 機器人帳號，範圍如下（正式規則草案見 [firebase/firestore.rules](firebase/firestore.rules)，發布步驟見 [firebase/PUBLISH.md](firebase/PUBLISH.md)）：

| 路徑 | 機器人可做的事 |
|---|---|
| `kv/botinfo` | 讀（帳戶、分類清單） |
| `mon/{YYYY-MM}` | 不需授權，可隨時 get 台灣時間（伺服器時間＋8 小時）**當月 M 前 1 個月到後 3 個月（M-1 ~ M+3，共 5 個月）**；範圍外拒絕；不可列舉、不可刪除。ChatGPT 另可建立或更新月份文件的 `r` 欄位 |
| `inbox/{id}` | 新增指令（不可自帶 `_ledgerInbox` 標記）；ChatGPT 可讀回自己 `chatgpt_` 開頭的指令 |
| `direct_receipts/{id}` | 只有 ChatGPT 可 get／create |
| 其餘（`kv/settings`、`budgets`、`rules` 等） | 不可讀寫 |

查帳腳本 `scripts/claude-ledger-search.cjs` 一次最多查 5 個月，且只能在當月前 1 個月到後 3 個月（M-1 ~ M+3，台灣時間）內；超出範圍回 `date_out_of_window`（含 `allowed_months` 起迄），不會讀帳本。不需 App 授權。
取分類清單：`echo '{"catalog":true}' | node scripts/claude-ledger-search.cjs`，回傳 `catalog.expense`／`catalog.income`（每個主分類含 `subs` 子類別）、`catalog.accounts` 與 `catalog.projects`（App 專案清單，`done` 為已結束；App v4.0.18 起同步，舊版 App 尚未同步前為空陣列），讀 `kv/botinfo`，不需日期、不受月份視窗限制。記帳前先取清單，分類與子類別只能從中選。

同一個回應的 `app` 是指令處理狀態：`ver`（App 版本）、`at`（最後一次看收件匣，毫秒）、`pending`（尚未完成的指令 `id`／`kind`／`state`／`why`）。`done` 是已寫入雲端的回條（`id`／`kind`／`dt`／`tm`／`n`／`at`，最多約 200 筆）。`rejected` 是最近被拒的指令（新的在前、最多 20 筆；`id`／`kind`／`dt`／`tm`／`n`／`rid`／`gid`／`why`／`at`，不含金額；App v5.0.89 起），`pending` 滿 40 筆看不到時查這裡。v5.0.87 起回條多了 `t`（毫秒，從開啟 App 或回到前景起算）：`cold`（1＝重新載入）、`sync`（首次同步完成，不需重新同步為 0）、`start`（開始處理這筆；App 開著時收到的指令這個值會很大）、`run`（處理到雲端確認）。判斷順序：在 `done`＝已處理；在 `pending`＝等待中或無效；兩邊都沒有＝尚未確認（App 可能還沒看到，**不要重送**，稍後再查）。`total` 大於 `pending` 筆數表示清單被截斷。`at` 早於送出時間＝App 還沒開；`app` 為 null＝App 尚未更新到 v5.0.82。

## 金額正規化（v4.0.24 起）

- App 寫入任何記錄前（`mutate()` → `normAmounts()`），`m`／`f`／`d` 依記錄幣別（有 `cu` 用 `cu`，否則用帳戶幣別）四捨五入：台幣、日圓、韓元為整數，其他幣別最多 2 位，正負對稱。不是有限數字就整批拒寫。
- 雲端上傳同一次寫入（≤400 筆）不拆批，轉帳兩側、分期與多品項一起成功或一起失敗。
- 舊資料檢查：`node scripts/migrate-amounts.cjs 記帳備份.json`（dry-run，不寫檔）；確認後加 `--apply` 產生只含修正記錄的檔案，用 App「合併匯入」匯入。可重複執行，修正後再跑為 0 筆。

## 發票重複提醒（v4.0.25 起）

- App 掃 QR 發票與「掃明細」（OCR 文字中讀到 `AB-12345678` 格式）時，比對既有記錄的 `tg:'inv:號碼'` 與 `inv` 欄位，重複就在預覽顯示既有那筆的日期、商家與同組合計；只提醒，不阻擋儲存。
- `scripts/claude-ledger-search.cjs` 新增 `invoice` 條件（兩碼英文＋8 碼數字，可含連字號），仍受 M-1～M+3 視窗限制，例：`{"month":"2026-12","invoice":"AB-12345678"}`。結果列會帶 `invoice` 與 `group`。

## 記錄附加欄位（v4.0.26 起）

需求名稱與實際短鍵對照。為控制月文件大小（1 MB 上限）只在有值時才存；舊資料沒有欄位時，讀取一律用 `recMeta(r)` 推算預設值，不需要遷移。

| 需求欄位 | 短鍵 | 值 | 舊資料預設 |
|---|---|---|---|
| `invoice_number` | `inv` | `AB12345678` 或不存 | 從 `tg:'inv:號碼'` 推算，否則 `null` |
| `reconcile_status` | `rs` | `pending`／`verified`／`manual` | 掃 QR 發票 `verified`；掃明細 `pending`；其他 `manual` |
| `source_type` | `so` | `screenshot`／`csv_import`／`manual` | `tg` 為 `inv:…` 或 `rcpt` 是 `screenshot`，其他 `manual` |
| `raw_ocr_text` | `ot` | 辨識原文，最多 2,000 字，同組只存第一筆 | `null` |
| `is_deleted` | `x` | 軟刪除標記 `1` | 未刪除 |

- 寫入時機：掃 QR 發票（`so:'screenshot'`、`rs:'verified'`、`inv`）、掃明細（`so:'screenshot'`、`rs:'pending'`、`ot`，OCR 讀到發票號碼也存 `inv`）、MOZE CSV 匯入（`so:'csv_import'`）、收件匣 `exp`／`inc` 帶 `inv`／`ocr`。
- App 內編輯存檔會保留這些欄位；使用者親自改過 `pending` 的記錄會變成 `verified`。
