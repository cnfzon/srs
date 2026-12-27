# SRS 智選循環回收站

讓使用者線上預約循環杯與餐盒，到據點掃 QR Code 領取；據點人員可以管理庫存、核銷、歸還與清洗，並搭配夾爪機器人原型。

> **目前是原型，還沒有正式上線的據點或使用者。** 源自 2026 技職盃黑客松作品，獲北區最佳設計獎。

| 想看什麼 | 文件 |
|---|---|
| 一頁產品說明 | [docs/PRODUCT_BRIEF.md](docs/PRODUCT_BRIEF.md) |
| 3 分鐘展示步驟 | [docs/DEMO.md](docs/DEMO.md) |
| 正式上線與退回步驟 | [docs/GO_LIVE.md](docs/GO_LIVE.md) |

## 解決什麼問題

循環容器分散在各個據點，借用的人不知道哪裡還有、還有幾個，常常白跑一趟；據點人員則要自己記錄庫存與領取。SRS 把庫存、預約、領取和歸還放在同一個系統裡。

- **使用者**：想借用循環容器的人
- **據點人員**：管理庫存、核對領取與歸還的人
- **機器人操作員**：由專案擁有者指定，負責操作夾爪機器人

## 畫面

以下都是示範模式的畫面，資料是假的。

| 容器庫存 | 預約領取 |
|---|---|
| ![容器庫存](docs/images/inventory.png) | ![預約領取](docs/images/request-qr.png) |
| **據點地圖** | **機器人遠端操作（模擬，未連接機器人）** |
| ![據點地圖](docs/images/map.png) | ![機器人遠端操作](docs/images/remote-stopped.png) |

**夾爪機構的設計模型**（靜態展示，非即時資料）

![夾爪 3D 模型](docs/images/gripper.png)

## 目前進度

| 狀態 | 功能 |
|---|---|
| **已完成**（有自動測試） | 據點庫存管理與即時更新；預約時扣庫存，不會超賣；30 分鐘未領自動釋放；QR Code 核銷，每筆只能一次；歸還與清洗，洗好才加回庫存；依角色限制權限 |
| **已完成** | 帳號登入；據點地圖 |
| **只能展示** | 夾爪 3D 模型（設計模型，非即時資料）；機器人遠端操作與影像辨識（黑客松原型，新版安全機制只在模擬環境測過，尚未在實機驗證） |
| **規劃中** | 機器人與預約系統串接；使用者試用 |

## 系統架構

```mermaid
flowchart LR
  U[使用者 / 據點人員 / 操作員] --> W[網站 Next.js]
  W -->|讀取庫存、管理據點| F[(Firestore)]
  W -->|預約、核銷、歸還| A[網站 API]
  A -->|交易式扣庫存與釋放| F
  W -->|指令、急停：僅限操作員| R[(Realtime Database)]
  R <-->|檢查指令、回報狀態| P[機器人端 Python]
  P --> C[控制器與夾爪]
  P -.->|WebRTC 影像| W
```

安全規則在 [firestore.rules](firestore.rules) 與 [database.rules.json](database.rules.json)。庫存與預約只能由伺服器端 API 修改；機器人只接受操作員名單中的帳號。

機器人在三種情況下會自動停下並鎖定，必須由現場人員解除：有人按下急停；AUTO 或 WORK 執行中，超過 3 秒收不到操作員頁面的連線；累積移動距離達到 100 公分。秒數與距離在 [script/.env.example](script/.env.example) 設定，**目前是保守的預設值，待實機確認**。

> 網頁上的緊急停止是透過網路傳送的軟體急停，**不能取代機器人上的實體急停裝置**。

## 在自己的電腦上執行

需要 [Node.js](https://nodejs.org/) 22、[pnpm](https://pnpm.io/) 10，以及 Java 11 以上（Firebase Emulator 需要）。

### 示範模式：不需要 Firebase 帳號

```bash
pnpm install
pnpm emulators   # 第一個視窗：啟動本機的假後端
pnpm demo        # 第二個視窗：建立假資料並啟動網站
```

打開 <http://localhost:3000>，用畫面上列出的示範帳號登入。

### 連接自己的 Firebase

1. 在 Firebase Console 建立專案，啟用 Authentication（Email、Google）、Firestore 和 Realtime Database。
2. `cp .env.example .env.local`，依檔案內的說明填入。
3. 部署安全規則：`pnpm dlx firebase-tools@14.10.1 deploy --only firestore:rules,database --project <專案 ID>`
4. 執行 `pnpm dev`。
5. 在 Console 指定權限（網站上無法自行修改）：
   - 據點人員：把 Firestore `users/{uid}` 的 `role` 改成 `staff`。
   - 機器人操作員：在 Realtime Database 新增 `operators/{uid}`，值為 `true`。

### 機器人端

需要指定的硬體與模型檔，兩者都不在這個 repo。設定欄位見 [script/.env.example](script/.env.example)，主程式是 [script/receive_data.py](script/receive_data.py)。沒有硬體時可以執行模擬器：

```bash
pip install firebase-admin==7.4.0
python script/simulate_robot.py   # 需要先執行 pnpm emulators
```

## 檢查與測試

```bash
pnpm typecheck
pnpm lint
pnpm build            # 需要 .env.local，或設定 NEXT_PUBLIC_USE_EMULATORS=true
pnpm test:emulator    # 安全規則與預約流程
pnpm test:robot       # 機器人安全邏輯與斷線測試，需要先 pip install firebase-admin==7.4.0
```

## 資料

| 位置 | 內容 |
|---|---|
| Firestore `users` | 電子郵件、顯示名稱、角色、建立與更新時間 |
| Firestore `stations` | 據點名稱、座標、容器品項與數量 |
| Firestore `requests` | 預約人、據點、品項、狀態與期限 |
| Realtime Database `operators` | 機器人操作員名單 |
| Realtime Database `command_bridge`、`webrtc_signaling` | 機器人指令、狀態與影像連線 |

## 團隊

三人團隊，分工為：網頁系統、夾爪機構、影像模型。

## 授權

尚未決定授權條款，目前不授權他人使用、修改或散布。機器人端使用的 [Ultralytics YOLO](https://github.com/ultralytics/ultralytics) 採 AGPL-3.0，商業使用前需要另行確認。
