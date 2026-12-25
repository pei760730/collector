# CLAUDE.md — collector 協作規則

> 接手這個 repo(含 AI)先讀這份。collector(原 short-video-bot,2026-07-15 改名;#9 三併一後為一殼多 target:**voc / tbvoc / of / ofgay**)= Telegram 短影音收集 bot,
> 取代舊 n8n 流程。貼「連結+備註」→ 解析→清理→判平台→抽 video ID→去重→**直接寫 voc 的 Google Sheet「參考池」分頁**。
> (2026-06-22:廢「暫存區」中間層 —— voc 已砍 sync-pool,bot 與 voc 同表同 SA,直寫參考池就是最終狀態。)
> **of 引擎 target 例外(`of` / `ofgay`)**:走 `src/engines/of/` vendored 獨立引擎(原 feed-collector,2026-07-15 併入,舊 repo archive)——暫存區英文 5 欄、STATUS 狀態流、tt_/dy_ 前綴,與 voc/tbvoc 刻意不同 scope(owner 拍板別硬拉 parity),**不在 TargetSpec 內**;`src/drain.ts` 依 `targets.ts` 的 `OF_ENGINE_TARGETS`(`isOfTarget`)委派,本檔以下各層描述**只適用 voc/tbvoc 殼**,of 引擎的契約/不變式見 `src/engines/of/` 內檔頭註解與 `tests/of/`。**`ofgay`(2026-08-08 加入)= 同一支引擎跑 gay 市場**:換 bot、換表(`OFGAY_` 前綴 secrets),引擎程式碼零差異;要再開市場照這個形狀加(`OF_ENGINE_TARGETS` 一個名字 + collect.yml 一筆 matrix),別 fork 引擎。上游 tbvoc 契約(原 clip-collector)同日併入:`src/targets.ts` + `contracts/tbvoc/` + `tests/contractTbvoc.test.ts`,SSoT 在 TeaBus-VOC repo。

## 第一層:永久紅線(違反就停)

1. **機密永不進 git**:`TELEGRAM_BOT_TOKEN`、`service_account.json`、`.env`。有人提議 commit 立刻拒絕(`.gitignore` 已擋)。
2. **未經明確同意不 commit / push / 開 PR**。在 branch 做完、跑 `npm test` + `npm run typecheck`、先報告,等 yes。
3. **只改被要求的部分**,不順手改旁邊的 code/欄位。
4. **修 bug 前先想**:能不能用 schema/設定/純函式擋掉?抽取/清理/分群規則的 SSOT 在 `@pei760730/collector-core`——要改去 core 改(先過 core 的 tests + dedupConformance),別在本 repo 憑印象重寫跑掉行為。(舊「n8n regex 1:1」紅線已退役 2026-07-03:pipeline 已兩輪對齊 core canonical,行為早非 n8n 1:1。)
5. **不在 Sheet 裡的事實不能編造**;寫入後反向驗證(讀回確認),CLI 自報成功不算數。

## 第二層:資料地圖

| 找什麼 | 去哪 |
|---|---|
| 「參考池」欄位 / schema(SSOT) | `src/types.ts`:`RefRow` / `POOL_COLUMNS`(= voc `schema.REFS` 4 欄;id 已於 2026-06-24 砍)+ `PLATFORM_CODE`(顯示名→小寫碼) |
| 去重 key 演算法(連結→key) | `src/pipeline/index.ts`:`dedupKey` = core `groupKey` re-export(平台:影片id 優先,抽不到退連結路徑;對齊 voc `cli._dedup_key`,原 `sync._dedup_key`、sync.py 砍除後邏輯搬到 cli) |
| 抽網址/清網址/判平台/抽 video ID | `@pei760730/collector-core`(SSOT;薄殼已於 2026-07-03 砍,直接 import core) |
| pipeline 組合(parse→組草稿) | `src/pipeline/index.ts`(`assembleDraft`,本地邏輯) |
| 去重 / 寫入 / 統計介面 | `src/storage/Storage.ts` |
| Google Sheets 實作 | `src/storage/googleSheets.ts` |
| 測試用記憶體 storage | `src/storage/memory.ts` |
| 收集流程 handler | `src/bot/handlers/collect.ts`(`runCollect`,不依賴 Telegraf) |
| `/stats` handler | `src/bot/handlers/stats.ts`(讀參考池統計)。挑片無 bot 指令:在 Sheet 勾「挑」→ GAS 搬待拍 |
| 指令路由 / 錯誤通知 | `src/bot/router.ts` |
| 訊息模板 | `src/messages/templates.ts` |
| 設定 / 環境變數 | `src/config.ts`(範本 `.env.example`) |

## 第三層:技術不變式

- **pipeline 全純函式**(來自 core):parse / cleanUrl / detectPlatform / extractVideoId 無副作用、無網路,I/O 隔在 storage + handler。改邏輯去 collector-core 改+補測試,本 repo 只測自己的行為(storage/drain/router/contract)。
- **測 router(telegraf)的攔截點**:telegraf `handleUpdate` **每筆更新都 `new Telegram(...)`**(telegraf.js),所以 stub `bot.telegram.sendMessage` / `.callApi` 對 context 無效(ctx 拿的是新實例)。要攔回覆/避免真連線,改 stub `Telegram.prototype.callApi`(測完還原)。範例見 `tests/router.test.ts`。
- **時區固定 `Asia/Taipei`**(`src/utils/date.ts`)。參考池「加入日期」用 ISO `YYYY-MM-DD`(`todayIsoTaipei`,對齊 voc schema)。
- **寫入一律 RAW**(不用 USER_ENTERED),避免 video ID / 開頭 0 被吃成數字。
- **訊息純文字**,不用 MarkdownV2(舊版跳脫漏字會發送失敗)。
- **去重靠連結 key**(`dedupKey`):寫入參考池前讀現有「連結」欄,候選與既有列都用同一支推 key,重複就跳過。**全表比對、無時間窗**(參考池是 voc 永久池,不像舊暫存區會 prune)。同支影片不同形態(youtu.be/watch?v=/shorts)收斂同 key;抓不到影片id 的退連結路徑 key。
- **storage 只認 `Storage` 介面**:換來源新增實作即可,handlers 不動。
- **最小權限**:Google 只用 `spreadsheets` scope。
- **fail fast**:缺必要 env 啟動就丟錯,不帶半套設定跑。
- **git tag dep bump 必驗 lock resolved**:bump `collector-core`(或任何 `github:…#tag` dep)時,改完 spec 必須重生/修正 lockfile,並確認 `package-lock.json` 該套件 `resolved` 的 commit sha == tag 指向的 sha(`gh api repos/pei760730/collector-core/git/ref/tags/<tag>`),PR body 附上該 sha。理由:`npm ci` 對 git dep 只驗 spec 字串不驗 resolved,spec 改了 lock 沒重生 → CI 綠著裝舊版。證據:PR #49 宣稱 bump v0.2.2,lock resolved 停在 v0.2.1 commit `95429dc`,生產跑舊版至 2026-07-04 體檢才發現(#51 直接升 v0.2.3 修復,並在 ci.yml 加「宣稱==實裝」守門,紅→綠反向驗證過)。日常由 ci.yml 守門步驟自動擋;此條供 bump 時主動照做,免得紅在 CI 才回頭修。**bump PR 必看 of dedupConformance/contract 測試綠**(單一 pin 四 target lockstep:voc/tbvoc/of/ofgay 共用同一個 core 版本,任一 target 契約測試紅就不能升)。**發現新版→開單已自動化(2026-07-06)**:`core-bump.yml` 每日 cron 呼叫 core 的 `consumer-bump.yml`(reusable,SSOT 在 core)自動開 bump PR(surgical 編輯 + npm ci 反向驗證 + dispatch CI + kai-notify),人只需授權 merge;手動 bump 時才照本條操作。失效條件:dep 改走 npm registry 發版(語意化版本 + integrity)後此條退役。
- **改治理規則要兩檔一起**:CLAUDE.md 的紅線/部署線/職責變動,同 PR 必 grep AGENTS.md(反之亦然)同步或刪除對應副本。理由:兩檔各存規則副本,單邊更新必留殭屍。證據:2026-07-03 CLAUDE.md 退役「n8n 1:1」紅線、#50 刪 Docker 線,AGENTS.md 硬規則 4 與職責清單至 2026-07-04 仍是舊版,兩檔互相矛盾(#51 已同步清掉)。失效條件:若日後 AGENTS.md 改為「只引用 CLAUDE.md 不複述規則」則此條退役。

## 第四層:環境

- 使用者 **Pei**([pei760730](https://github.com/pei760730)),回覆繁體中文、短句直接。
- 技術棧已定案:Node.js + TypeScript、telegraf、googleapis、dayjs、vitest。儲存 Google Sheets。
- **部署:GitHub Actions cron drain($0,預設)** —— `.github/workflows/collect.yml` 設 `*/5` 跑 `npm run drain`(`src/drain.ts`:`getUpdates` 撈乾→`handleUpdate`→ack→結束),但 GitHub 對 public repo 高頻排程大幅節流,**實際到班率遠低於申請值,且會隨 repo 變安靜繼續往下**——數字的唯一正本在 `collect.yml` 的 schedule 註解(含重量指令),本檔不複述、以免兩處對不上(2026-09-08 就發生過:#112 更新了 workflow、漏了這裡)。Telegram 留更新 ~24h,只要**最長間隔** < 24h 就不漏;每次 run 撈乾全部 pending,漏跑自癒;真的超過 24h 時,`collect.yml` 的 `retention-gap` job 會在下一次整輪收件成功時推一則,講明「哪段時間傳的可能收不到、請重傳」(查詢連續失敗、這個 job 自己派不到機器、或通知沒送成,會漏;有 target 一直失敗就要等它修好)。**`heartbeat.yml` 是死人開關**(申請每 6h,實際也會一起晚到):collect.yml 最新 run 距今 >6h 自動補 dispatch(並每輪對 collect.yml 與 heartbeat.yml 自己呼叫 `gh workflow enable` API 保活,防 60 天無活動停用),>18h 或補觸發失敗才推 kai-notify;heartbeat 自己 failure/cancelled 由獨立 notify-broken job 通知 —— collect.yml 的 `if: failure()` 只在「有 run」時響,排程沒被排進去是它看不到的。**公開 log 紀律**:錯誤一律經 `src/shared/errorSummary.ts`(`errSummary`/`errDetail`,遮 Telegram token)轉字串再 log,不要 `logger.error(msg, err)` 丟整個錯誤物件(GaxiosError 會把 `config.body` = 整列連結印進公開 log)。**不要在本機 Docker/WSL2 跑常駐**:連 googleapis 帶 JWT 大封包會 `Premature close`(WSL2 MTU 丟大封包)。Docker/webhook 部署線已於 2026-07-03 解散(生產走 cron drain 數月、常駐線從未上場);`npm run dev` = 本機 long polling,僅開發用。
- 開發指令:`npm run dev`(tsx watch)、`npm test`、`npm run typecheck`、`npm run build`。

## 第五層:待確認(邊做邊修)

- `/stats` 顯示哪些數字 —— 現為預設版,**讀「參考池」**(總筆數+各平台+本週/本月+最近5筆)。注意:已挑走的素材會搬離參考池,故統計反映「目前池中未挑」的素材,不含已挑/已拍。
- `/move` 已退役(隨第二輪瘦身砍 STATUS 欄一起;`move.ts` 已刪)。`/pick` 也已退役(2026-06-23,見第六層):挑片統一走 Sheet 勾「挑」→ GAS 搬待拍。
- 短網址展開已於生產開啟(collect.yml `EXPAND_SHORT_URLS="true"`,失敗 graceful fallback);本機開發預設仍關(config 預設 false)。

## 第六層:與 voc 對接契約(改欄位前先讀!跨 repo)

bot 是上游:**直接寫** Google 表「**短影音進度N**」(`<SHEET_ID>`,= voc 的 `VOC_SPREADSHEET_ID`)的「**參考池**」分頁。
2026-06-22 起廢「暫存區」中間層 —— voc 已砍 `sync.py` / `sync-pool`(暫存區→參考池 每日複製是純儀式,第一性原理刪除)。bot 與 voc 同一張表、同一把 SA,bot 直寫參考池就是最終狀態。

- **同一張表**:bot `GOOGLE_SHEET_ID` 必須 = voc `VOC_SPREADSHEET_ID`(`<SHEET_ID>`)。憑證共用 voc 的 `service_account.json`(`<SERVICE_ACCOUNT>`)。
- **參考池由 voc 擁有,bot 不自建/不改表頭**:voc `init-sheet` 建「參考池」。bot `GoogleSheetsStorage.ensureHeader` 只**驗表頭對齊**,缺分頁 / 表頭不齊一律 fail-fast(不替 voc 動表結構,避免錯欄寫入靜默毀 voc 的池)。
- **契約欄位 = voc `schema.REFS` 4 欄(改名要兩 repo 一起)**。bot append 依**實際表頭具名解析**(`resolveHeaderIndexes`+`placeRow`,容忍表頭重排/前置多欄,必要欄缺失才 fail-fast);由 `tests/contract.test.ts` + `tests/headerMap.test.ts` 守(改欄名 → CI 紅):
  - (`id` 已於 2026-06-24 砍除:純流水號、非去重 key,挑走搬待拍另發 T 號不沿用 → 廢標籤。)
  - `平台`:**小寫碼**(`PLATFORM_CODE`:tiktok/youtube/facebook/instagram/threads/x/douyin/xiaohongshu;認不得 → `unknown`)。voc 全系統用小寫碼。
  - `連結`:乾淨連結 —— 「打開」+ 去重的唯一 key。
  - `挑`:checkbox,bot 寫**留空**(=還沒挑)。人在 Sheet 勾它 → GAS 即時搬待拍。
  - `加入日期`:ISO `YYYY-MM-DD`(`todayIsoTaipei`;voc `normalize_date` 也吃 ISO)。
- **NOTE/VIDEO_ID/SENDER 不進參考池**(voc 設計如此,不是漏):參考池只存不可化約的 4 欄,梗/點子在搬進待拍後填「待拍.備註」。去重 key 寫入前由連結即時推導(`dedupKey`),不需存欄。
- **去重(寫入前,bot 端負責)**:`src/pipeline/index.ts` 的 `dedupKey` = core `groupKey` re-export,對齊 voc `cli._dedup_key`(原 `sync._dedup_key`,sync.py 砍除後邏輯搬到 cli)—— 優先「平台:影片id」(讓 youtu.be/watch?v=/shorts 收斂),抽不到才退連結路徑(砍 query/fragment + 去尾斜線 + lower)。`collect` 寫入前讀現有「連結」欄、候選與既有列同支推 key 比對,重複跳過。**全表比對、無時間窗**(參考池永久池,不 prune)。
  - **範圍限制(已知,刻意)**:只比對**參考池**的「連結」欄,不比對 待拍/完成。被 `pick` 搬走的素材若再次分享,bot 會當新素材再收一筆(舊 `sync.py` 會連 待拍/完成 一起比)。換取 bot 不耦合 voc 全 schema;若日後重複太多,再在 bot 端擴比對範圍。
- **挑片 = 在 Sheet 勾「挑」(bot 不參與)**:人在「參考池」勾「挑」checkbox → voc 的 GAS `pickScan_`(onEdit simple trigger)即時把該列整列搬進待拍、發 T 號、刪參考池本列。bot 沒有挑片指令。
  - **`/pick` 已退役(2026-06-23)**:原本 `/pick R####` 靠 `id`(R 號)在參考池找列打勾。但 bot 直寫的列 `id` 留空(無 R 號),`/pick` 定位不到;且本來就要打字,單人作業多餘。連 `bot/handlers/pick.ts` + `storage/poolPick.ts` 一起砍。挑片統一走 Sheet 勾「挑」。
  - **沒有 `voc pick` 指令**:搬移在 GAS(`pickScan_`),不是 Python CLI。別在文件/註解寫「voc pick」(會誤導)。
- **平台偵測器兩套、各自獨立**:bot `detectPlatform`(hostname)與 voc `parse_url`(regex)是兩份實作。bot 是參考池唯一寫入者 → 平台欄以 bot 判定為準(voc 不再 re-derive)。`contract.test.ts` 釘住 bot 8 個平台碼都落在 voc 認得的小寫碼集合。
- **改 voc 一律另開 voc session**,別從 bot 滑上游。
- 驗證腳本:`npx tsx scripts/verify-sheet.ts`(列分頁 + 印參考池表頭)。⚠️ **voc 專用**(寫死 voc 4 欄+「參考池」+本機 `./service_account.json`);tbvoc/of 真表守門靠 drain 內建 `ensureHeader`。(`read-refs.ts` 已砍 2026-07-03:sheet id 是佔位符跑不起來、驗的 sync-pool 已死。)
