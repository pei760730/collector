# 單筆收錄到底有沒有進表？

先跑 `npm run reconcile -- --demo` 看合成案例。之後以 **本機的** JSON 替代 `--demo`；加 `--json` 可交給另一工具。只需要 Node，沒有登入、網路、寫表、重送或補收動作。請勿把客戶連結、私訊、ID 或正式匯出提交到 git、Issue 或 Actions。

**三個不同的問題：** Telegram 是否收走這個 update（不是「bot 有沒有回訊息」）？這筆 append 是否得到 Sheets 的成功回執？手上的表快照有沒有同一個項目？答案不一定相同。舊版正常運行時不一定保留逐筆回執；工具不會從總筆數、聊天已讀或空白表推算。

### 匯入所需的最少資料

複製 `examples/reconcile.synthetic.json` 到 **repo 外面**。同一次對帳只用同一組 bot 的連續佇列、每個 target 各一份目的工作表快照；不是用多日匯出混當現況。格式的 version 是 1。

* **updates**：`target`（voc、tbvoc、of、ofgay）、`updateId`（Telegram update_id，不是 message_id）、`receivedAt`（該訊息進入的時間，要有時區）、`kind`、`key`。用不同代號代替不同內容；相同 canonical key 一致取代。voc/tbvoc 取既有 dedup key，of/ofgay 可解析項目取既有 VIDEO_ID，kind 為 stable；raw_* 項目用同一清理後 CLEAN_URL 的代號、kind 為 raw。不要重新訂一套 URL 正規化。拿不到對應 key 就不要提供猜測的匹配列。
* **observations**：每筆記 `target, updateId, at, type`。只能填能追到這個 update 的證據。`append-ok` 是該次 append 成功回應；`append-unknown` 是已送但回應不明，不是 append 前的錯誤。`poll-ok` 和 `poll-unknown` 另填同一 bot 在這段連續追蹤中的請求 `offset`，它必須大於 updateId；前者是 getUpdates **成功回應**，後者是已送請求但結果不明。`drain-stopped` 是這一輪逐筆可定位的中止，不代表一定會重領。只有 run 統計、沒有對應證據時就填空陣列。
* **rows**：在既有本機匯出中找相符列，填 `target, key, kind, row`（含表頭，資料從第 2 列起）、`day`（表上台北日期，轉成 YYYY-MM-DD）和 `observedAt`（這份匯出的快照時間，帶時區）。同一 target 的列必須來自同一時點；比訊息更早的內容快照不算本筆找到。跨午夜請查看兩天，而不是用執行日期當 update 身分。沒有完整快照、已被下游搬走，或剛好找不到，均**不能**據以證明「沒收過」。工具不會連線補查。
* 輸出不重印 key。人名或來源網址也不需要輸入。報告有 updateId、日期和列號；正式使用時留在本機。

### 如何採取下一步

依下列順序判定：

1. **需人工核對**：同一鍵有多筆候選列，或 raw 只有一筆候選列但沒有本筆的追加成功回執。先核對目的地與既有收錄紀錄。
2. **已找到**：有本筆的追加成功回執，或快照裡找到唯一的穩定項目。後者只證明內容在表上，不說是本次寫入。
3. **需人工核對**：若仍無入表證據、但 Telegram 已確認收走這筆 update，即使追加回應不明或這輪中止，也要先查目的地，不等下一輪重領。
4. **先不要重貼**：如果尚未確認 Telegram 已收走，而追加或確認結果不明，或這輪中止，先找目的地或下一輪的證據再跑。
5. **需人工核對**：其餘逐筆證據不足的情況。

這個工具在任何狀態下都不會建議自動重送。尤其 raw 可能是不同人／不同次主動重貼，不可從跨日的相同 URL 或相同列數推導成同一筆。
