# 上線步驟

給專案擁有者和現場操作機器人的隊友。照順序做，每一步確認過再做下一步。

**開始前要知道**

- 新版網站、Firebase 規則和機器人程式的資料格式與舊版不相容，要在同一個時段一起更新。
- 正式網站由 `main` 分支自動部署，所以**合併 PR 就等於上線**。第 4 步之前都不要合併。
- 整個過程中機器人保持斷電，直到第 7 步。
- 標示 🔒 的步驟只能由專案擁有者做，因為需要你的帳號，或會影響正式環境。

| 順序 | 步驟 | 誰做 | 影響正式環境 |
|---|---|---|---|
| 1 | 更換 TURN 帳密 | 🔒 擁有者 | 舊版影像可能中斷 |
| 2 | 備份與停用機器人 | 🔒 擁有者 | 否 |
| 3 | 設定 Vercel 環境變數 | 🔒 擁有者 | 下次部署才生效 |
| 4 | 部署規則並合併 PR | 🔒 擁有者 | **是，網站會中斷幾分鐘** |
| 5 | 指定帳號權限 | 🔒 擁有者 | 是 |
| 6 | 開啟定時釋放 | 🔒 擁有者 | 是 |
| 7 | 更新機器人電腦 | 隊友，設定值由擁有者提供 | 否，機器人仍不動作 |
| 8 | 實機急停測試 | 🔒 擁有者與隊友，至少兩人在場 | 機器人會動 |

## 1. 更換 TURN 帳密 🔒

舊帳密在公開 repo 的歷史裡，改程式無法收回，只能到服務商作廢。這一步和其他步驟無關，**現在就可以做**。

- **做法**
  1. 登入 Metered 後台，開 TURN Server → Credentials → Create Credential，建立一組新的。
  2. 把新帳密記在密碼管理工具，第 7 步會用到。不要寫進 repo、PR 或聊天室。
  3. 刪除舊的那一組。後台若找不到刪除按鈕，用官方的 [Delete Credential API](https://www.metered.ca/docs/turn-rest-api/delete-credential/)。
- **確認**：後台清單只剩新的那組。過幾天再看一次用量，確認沒有不明流量。
- **退回**：不要恢復舊帳密。新的有問題就再建一組。

## 2. 備份與停用機器人 🔒

- **做法**
  1. 機器人斷電，關閉機器人電腦上的程式。
  2. 在 Firebase Console 把 **Firestore** 和 **Realtime Database** 目前的規則全文各複製一份，存在 repo 以外的地方並註明日期。用指令部署會直接覆蓋掉 Console 上的規則。
  3. 截圖或抄下 Firestore `stations` 的據點與數量。
  4. 在 Vercel 的 Deployments 記下目前 Production 是哪一筆。
- **確認**：兩份規則、一份據點資料和一筆部署紀錄都在手上。
- **退回**：不需要。

## 3. 設定 Vercel 環境變數 🔒

在 Vercel 專案的 Settings → Environment Variables 設定：

| 名稱 | 內容 | 環境 |
|---|---|---|
| 原有的六個 `NEXT_PUBLIC_FIREBASE_*` | 不用改 | — |
| `NEXT_PUBLIC_FIREBASE_DATABASE_URL` | Realtime Database 上方顯示的網址。可能已經設過，先看一下 | Production、Preview |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | 服務帳號金鑰，整份 JSON 放在同一行 | **只勾 Production** |
| `CRON_SECRET` | 自己產生的亂數，指令見下方 | **只勾 Production** |
| `NEXT_PUBLIC_MAP_TILE_URL`、`_ATTRIBUTION` | 選填。不填就用 OpenStreetMap | Production |

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

服務帳號金鑰可以繞過所有安全規則。不要給 Preview，下載的檔案用完就從電腦刪掉。

- **確認**：清單裡看得到上面的名稱，而且後兩個密鑰只套用在 Production。
- **退回**：刪除新增的變數。已經部署的版本會保留當時的值，要重新部署才會改變。

## 4. 部署規則並合併 PR 🔒

先換規則，再換網站：中間幾分鐘舊網站會不能用，但不會有「新網站配上舊規則」的空窗。

- **做法**
  1. 在 repo 執行：

     ```bash
     git checkout investor-ready
     pnpm test:emulator     # 先確認規則測試通過
     pnpm dlx firebase-tools@14.10.1 login
     pnpm dlx firebase-tools@14.10.1 deploy --only firestore:rules,database --project <專案 ID>
     ```

  2. 規則要幾分鐘才會完全生效。
  3. 在 GitHub 把 PR 改成 Ready for review，再合併到 `main`，等 Vercel 的 Production 部署完成。
- **確認**
  1. Firebase Console 的規則和 [firestore.rules](../firestore.rules)、[database.rules.json](../database.rules.json) 相同。
  2. **檢查 Realtime Database 的 `operators` 和 Firestore 每個 `users` 的 `role`，刪除不認識的項目。** 舊規則若太寬鬆，之前可能有人自己加過權限。
  3. 用一般帳號登入：看得到據點，沒有「新增據點」；「機器人遠端操作」顯示沒有權限。
  4. 用一般帳號預約 1 個再取消，庫存先減後加。失敗並顯示「系統異常」時，多半是第 3 步的服務帳號金鑰有問題。
  5. 測試 Google 登入和重設密碼信。這兩項沒有在正式環境測過。
- **退回**
  1. 網站：Vercel 專案首頁的 Production Deployment → Instant Rollback，選第 2 步記下的那筆。免費方案只能退回前一個部署。退回後，新的合併不會自動上線，要手動恢復。
  2. 規則：把第 2 步備份的規則貼回 Console 並發布。
  3. 舊網站在新規則下不能預約。除非真的要恢復舊網站，否則**保留新規則**，讓網站暫停比較安全。

## 5. 指定帳號權限 🔒

網站上不能改權限，只能在 Firebase Console 手動設定。帳號要先登入過網站一次。

- **做法**
  1. 在 Authentication 找到帳號的 UID。
  2. 據點人員：Firestore `users/{UID}` 的 `role` 改成 `staff`。
  3. 機器人操作員：Realtime Database 新增 `operators/{UID}`，值是布林 `true`，不是文字。
- **確認**：據點人員看得到「核銷預約」和「歸還與清洗」；操作員開「機器人遠端操作」顯示離線，不是沒有權限。用 1 個容器走完預約、核銷、歸還、清洗，庫存回到原本的數量。
- **退回**：`role` 改回 `user`，刪除 `operators/{UID}`。立刻生效。

## 6. 開啟定時釋放 🔒

[排程](../.github/workflows/release-expired.yml)每 5 分鐘呼叫網站一次，合併到 `main` 之後才會執行。沒設定時不會動作，過期預約改由有人開頁面或預約時釋放。

- **做法**：GitHub repo 的 Settings → Secrets and variables → Actions：
  1. Secrets 新增 `CRON_SECRET`，和 Vercel 上的相同。
  2. Variables 新增 `SITE_URL`，填正式網站網址。
- **確認**：Actions → 釋放過期預約 → Run workflow，紀錄最後出現 `{"released":0}` 或其他數字。出現 401 代表兩邊的密鑰不同，或設定密鑰後還沒重新部署網站。
- **退回**：刪除 `SITE_URL`，或在 Actions 頁停用這個工作流程。
- **限制**
  - GitHub 尖峰時可能延遲或略過；repo 連續 60 天沒有活動時會自動停用，要手動再打開。
  - 公開 repo 免費。**若改成私人 repo，每月約 8,640 次會消耗免費額度**，要先拉長間隔或改用下列方案。

| 替代方案 | 費用（2026-12 官網） | 差別 |
|---|---|---|
| Vercel Cron 免費方案 | 0 元 | 一天只能一次，不夠用 |
| Vercel Cron Pro 方案 | 每個開發席位每月 20 美元 | 可到每分鐘一次 |
| Firebase 排程函式 | 要改用隨用隨付方案；每個排程每月 0.10 美元，前 3 個免費，另計函式用量 | 要另外寫函式 |

## 7. 更新機器人電腦

機器人的動力維持關閉，只開電腦。

- **做法**
  1. 更新程式：`git checkout main`、`git pull`。
  2. `pip install -r script/requirements.txt`。
  3. 把 [script/.env.example](../script/.env.example) 複製成 `script/.env` 並填好。TURN 用第 1 步的新帳密。三個安全上限先用預設值。
  4. 啟動：`python script/receive_data.py`。
  5. 執行 `pip freeze`，把實際版本交給負責程式的人補進 `requirements.txt`。
- **確認**
  1. 視窗下方有「緊急停止」和「現場解除急停」。
  2. 操作員開「機器人遠端操作」顯示已連線，沒有「模擬」字樣。
  3. 影像看得到，換成手機網路再試一次，確認 TURN 有效。
- **退回**：關閉程式並讓機器人停用。**不要改用舊版程式操作機器人**，舊版的急停停不了 AUTO 和 WORK。

## 8. 實機急停測試 🔒

目前所有安全機制只在模擬環境測過。**下列項目全部通過之前，不要在觀眾面前開動機器人。**

準備：一人守在實體急停裝置或電源開關旁，一人操作；旁人離開活動範圍；夾爪不放物品；第一輪盡量架高或拆下傳動。

| # | 測試 | 預期 | 結果與日期 |
|---|---|---|---|
| 1 | 移動中按**實體**急停，或切斷電源 | 立刻停止。做不到就停在這裡，先補實體急停 | |
| 2 | 移動中按視窗的「緊急停止」 | 立刻停止，30 秒後仍不動；按「現場解除急停」後才能再動 | |
| 3 | 送兩次 MOVE 5 公分，量實際位移 | 共 10 公分代表是相對距離，停在 5 公分代表是座標。把結果記下來 | |
| 4 | 執行 WORK，網頁按「緊急停止」 | 機器人停止後，網頁才顯示已停止。記錄秒數 | |
| 5 | 執行 WORK，關掉操作頁 | 約 3 秒內停下並鎖定；重開網頁也不會自己恢復 | |
| 6 | 執行 WORK，拔掉機器人電腦的對外網路 | 約 3 秒內停下並鎖定；接回網路、重開程式都仍然鎖定 | |
| 7 | 執行 AUTO，重複第 5、6 項 | 同上。AUTO 很短，要在剛開始時就中斷 | |
| 8 | 重複移動到累積 100 公分 | 超過上限前鎖定，解除後重新累計 | |
| 9 | 移動中強制關閉機器人程式；再試拔掉電腦與控制器之間的網路線 | **軟體急停這時送不出去**。觀察控制器會不會自己停；不會的話，只能靠實體急停，並要在控制器端加上逾時停止 | |

測完要決定：

- `OPERATOR_TIMEOUT_S`（預設 3 秒）：網路不穩而常誤停才調高，並重測第 5、6 項。
- `MAX_TRAVEL_CM`（預設 100 公分）與 `MAX_MOVE_CM`（預設 30 公分）：不能超過機構實際的安全行程。
- 第 3 項若是座標：WORK 放下物件後會移到座標 8，但程式記錄的位置沒有跟著更新，下一次移動可能一次跳很遠。要先修正才能使用 WORK。

操作時的規則：只開一個操作員頁面。另一個操作員的頁面如果還開著，機器人會以為仍有人在看，不會因為斷線而停下。現場按 AUTO 或 WORK 也需要有操作員開著遠端操作頁。

- **確認**：九項都有結果與日期，兩人都同意可以使用。
- **退回**：切斷動力並移除所有 `operators`，遠端就不能再控制。網站的預約功能不受影響。

## 全部退回

依相反順序：機器人斷電 → 停用排程 → 網站 Instant Rollback → 必要時還原規則。新增的環境變數可以留著。TURN 不要退回。

新版寫入的歸還紀錄舊網站看不懂，但不會壞掉；清洗中、還沒加回庫存的容器要手動補回數量。
