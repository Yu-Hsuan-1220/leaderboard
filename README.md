# leaderboard

給 HTML 遊戲 artifact 用的排行榜 API。Node 24 + 內建 SQLite（`node:sqlite`），**零相依套件**。

- 玩家帳號是全域的：建立一次，所有遊戲共用。名字不分大小寫（`Amy` = `amy`），顯示時用第一次註冊的寫法。
- 每個遊戲每位玩家只存**個人最高分**；分數可以是小數，越高越好。
- 遊戲不用註冊，`game` id 第一次被送分數時自動出現（`[a-z0-9_-]`，不分大小寫）。

## API

| Method | Path | Body | 回傳 |
|---|---|---|---|
| `POST` | `/api/players` | `{"name":"Amy"}` | `201 {"name","createdAt"}`；名字已存在 → `409 {"error":"name_taken","name":"Amy"}` |
| `GET` | `/api/players` | | 所有已註冊名字 `["Amy","Bob"]`（給「選既有名字」用） |
| `GET` | `/api/players/{name}` | | `{"name","createdAt","scores":[{"game","score","updatedAt"}]}` |
| `POST` | `/api/games/{game}/scores` | `{"name":"Amy","score":12.5}` | `{"name","game","score","best","updated","rank","isTop"}`；未註冊 → `404 player_not_found` |
| `GET` | `/api/games/{game}/leaderboard?limit=100` | | `[{"rank":1,"name":"Bob","score":300}, ...]`（同分同名次，先達成的排前面） |
| `GET` | `/api/games/{game}/top` | | `{"name":"Bob","score":300}`，沒人玩過時為 `null` |
| `GET` | `/api/games/{game}/players` | | 玩過這個遊戲的名字 `["Amy","Bob"]` |
| `GET` | `/healthz` | | `{"ok":true}` |

錯誤格式統一為 `{"error":"<code>","message":"..."}`。`updated` 代表這次是否刷新個人最高分，`isTop` 代表是否為全場第一。

## Artifact 端怎麼接

把 [examples/demo.html](examples/demo.html) 裡標示 `Copy this block` 的 `createLeaderboard()` 貼進遊戲：

```js
const lb = createLeaderboard('https://leaderboard.example.com', 'snake');
await lb.register('Amy');            // 建新帳號（409 = 名字已存在，可直接用）
const names = await lb.allPlayers(); // 讓玩家選既有名字
const r = await lb.submit('Amy', 12.5);
const top = await lb.top();          // 遊玩時顯示「最高分：Bob 300」
```

直接用瀏覽器開 `examples/demo.html` 就能對本機或已部署的 API 測試。

## 本機開發

```bash
npm start          # http://localhost:8080，DB 在 ./data/leaderboard.db
npm test
```

環境變數：

| 變數 | 預設 | 說明 |
|---|---|---|
| `PORT` | `8080` | |
| `DB_PATH` | `./data/leaderboard.db`（image 內為 `/data/leaderboard.db`） | SQLite 檔案位置 |
| `ALLOWED_ORIGINS` | `*` | CORS 白名單，逗號分隔，例如 `https://games.company.com` |

## Build image（GitHub Actions → ghcr.io）

`.github/workflows/build.yml` 會先跑測試，再 build `linux/amd64` + `linux/arm64`：

- push 到 `main` → `ghcr.io/<owner>/<repo>:latest`、`:sha-xxxxxxx`
- push tag `v0.1.0` → `ghcr.io/<owner>/<repo>:0.1.0`

> 第一次 push 後到 GitHub → Packages → 該 package → Package settings，確認 visibility 是 **Public**，公司叢集才能不帶 secret 拉取。

## 部署（ArgoCD）

ArgoCD Application 指向這個 repo 的 `deploy/` 目錄（kustomize）。部署前要改：

1. `deploy/deployment.yaml`：`image` 已設為 `ghcr.io/yu-hsuan-1220/leaderboard:0.1.0`；發新版時改這個 tag（不要用 `latest`，ArgoCD 才看得到變更）。
2. `deploy/ingress.yaml`：`host`、`ingressClassName`、TLS。
3. `deploy/pvc.yaml`：需要的話指定 `storageClassName`。

SQLite 的注意事項（manifests 已處理）：

- `replicas: 1` + `strategy: Recreate`：只能有一個 Pod 寫 DB，更新時先停舊的再起新的（會有幾秒中斷）。
- 資料在 PVC `leaderboard-data`，已加 `Prune=false,Delete=false`，避免 ArgoCD 刪掉分數。
- 備份：`kubectl cp <pod>:/data/leaderboard.db ./backup.db`（WAL 模式下建議同時複製 `-wal` 檔，或先停寫入）。
