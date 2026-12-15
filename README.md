# VeloTrace

VeloTrace 是自托管的个人骑行平台：支持 Strava / Garmin Connect 同步与 GPX / FIT / TCX 上传，界面以骑行为中心，提供**热力图与探索**、**活动详情三向联动分析**、**训练负荷**、**骑行海报与骑行影片**，并可与 VeloCut 和 VeloRealm 互通。

**在线演示与下载**：<https://mihulejiang.github.io/velotrace/>（演示是网页版的真实界面，数据为合成示例，只读）。

---

## 核心功能

### 1. 首页与导航
- **首页「骑行动态」**：按月分组的轨迹墙，里程领衔，右侧是带底图的路线预览；侧栏有本周 / 本月对比上期、年度概览与目标。
- **导航**：主导航为热力图、统计、训练、装备、搜索；活动列表（搜索、筛选、排序、批量修正运动类型）从首页「筛选与管理」进入。
- **界面语言**：桌面版、网页版与手机版共用一套语言切换，支持 30 种界面语言（含简体、繁体中文与英文）；缺译的文案先退到同文种的其他写法（如繁体退到简体），再退到英文。
- **单用户本地免登录**：设置 `LOCAL_AUTO_SIGN_IN_USERNAME` 后打开即登录（默认关闭）。开启期间任何能访问端口的人都会以该用户身份登录，只适合本机使用。

### 2. 热力图与探索（`/heatmap`）
- **后端接口**：`GET /api/v1/activities/heatmap` 按当前用户隔离，支持日期区间、运动大类与具体类型筛选；默认返回全部有效原始 GPS 点，只有显式传 `max_points_per_track` 时才抽稀。
- **渲染**：「足迹点」（默认）、「发光轨迹」与「3D 轨迹」三种模式，以及单次骑行的海拔起伏立体视图（`mode=elevation`）；可调不透明度和点大小；底部时间轴可拖动或播放回放（3D 轨迹模式下隐藏）；筛选、底图和模式写入 URL；滚轮直接缩放地图。
- **3D 轨迹**（`mode=lines3d`）：轨迹贴在 3D 地形上，按每段被多少次不同骑行经过着色（紫色到暖白），经过次数较多的路段加发光；次数按当前缩放层级的六边形网格统计，同一次骑行在同一格只计一次。
- 在图层面板开启**社区热力图叠加**，使用已获授权的 XYZ 栅格图源并调节不透明度。配置有效预设后，图源设置只显示开关，关闭叠加层也不会显示地址输入框。
  - **Docker** 的 `COMMUNITY_HEATMAP_PATH` 必须是以单个 `/` 开头的同源路径，且只能使用 `[A-Za-z0-9/._{}-]` 中的字符。`docker/start.sh` 将有效路径写入 `frontend/dist/env.js` 的运行时副本。其他值会记入日志并忽略，包括带 `@`、`%` 或查询参数的路径。若图源需要 `@2x` 或查询参数，可用 `/rides/{z}/{x}/{y}.png` 作为预设，由反向代理改写为完整的上游地址。
  - [裸机网页版](docs/getting-started/bare-metal.md#5-build-the-frontend) 不运行该脚本。仅设置后端环境变量无法传递预设，请在 `frontend/dist/env.js` 的 `window.env` 中加入 `COMMUNITY_HEATMAP_PATH: "/rides/{z}/{x}/{y}.png"`。
  - [桌面版](docs/getting-started/desktop-app.md#community-heatmap) 还接受本机回环地址，如 `http://127.0.0.1:4269/rides/{z}/{x}/{y}.png`，主机也可用 `localhost` 或 `[::1]`（桌面版的后端响应头与前端构建默认均已在 `connect-src` 中放行 `http://127.0.0.1:*`、`http://localhost:*` 和 `http://[::1]:*`）。环境变量 `COMMUNITY_HEATMAP_PATH` 优先于 `launcher.json` 中的 `community_heatmap_url`。仅在 `DESKTOP_MODE=true` 时，后端才动态生成 `/env.js`。
  - 要手动输入 URL 模板，先清除预设。桌面版移除环境变量 `COMMUNITY_HEATMAP_PATH` 和 `launcher.json` 中的 `community_heatmap_url` 后重启应用。Docker 移除 `COMMUNITY_HEATMAP_PATH` 后重建容器，裸机版从 `frontend/dist/env.js` 中删除该项，随后刷新网页。手填地址只在本页使用。
  - 预设不接受外部主机。建议用反向代理将远程瓦片映射到同源路径，桌面版也可用 `127.0.0.1`、`localhost` 或 `[::1]` 上的本地代理，无需修改源码。无预设时，可直接输入内置允许列表中图源的 HTTPS 模板。
  - MapLibre GL 通过浏览器的 `fetch()` 加载栅格瓦片。本机瓦片服务器或代理与桌面版端口不同时，除 CSP 放行瓦片源外，瓦片响应还需包含 CORS 头 `Access-Control-Allow-Origin`，值为桌面版的实际源（含端口）或 `*`。
  - 手动直连列表外的图源时，生产版的后端响应头和 `frontend/dist/index.html` 中的 `<meta>` 都要在内容安全策略（CSP）的 `connect-src` 中放行该源。运行时设置 [`CSP_ADDITIONAL_CONNECT_SRC`](docs/getting-started/advanced-setup.md#supported-environment-variables) 会扩展后端响应头：
    - **Docker** 中，当 `VELOTRACE_HOST` 为合法 HTTP(S) 源（含主机名、IPv4 地址及带方括号的 IPv6 地址如 `http://[::1]:8080`）时，`docker/start.sh` 会在启动时用 `'self'`、`VELOTRACE_HOST` 及其 WebSocket 源、固定列表 `EXTERNAL_CONNECT`、可选的 `VELOCUT_URL` 源以及合法的 `CSP_ADDITIONAL_CONNECT_SRC` 条目替换 `<meta>` 中的 `connect-src`。
    - 非 Docker 部署保留前端构建时的 `<meta>` 策略（`frontend/vite.config.ts` 构建时也会读取 `CSP_ADDITIONAL_CONNECT_SRC` 中的 `http(s)://` 源），需在构建前端时传入 `CSP_ADDITIONAL_CONNECT_SRC`（或在 `frontend/vite.config.ts` 中加入该源）并重新构建前端。
  - 网页部署在 HTTPS 或 `localhost` 上运行时（桌面版默认关闭 Service Worker），Workbox 按构建时的哈希预缓存 `/index.html`，不预缓存 `/env.js`。更改 `CSP_ADDITIONAL_CONNECT_SRC`、`VELOCUT_URL` 或 `EXTERNAL_CONNECT` 后，Docker 启动时改写 `<meta>` 的 `connect-src` 不会更新 `sw.js` 中的哈希。如果浏览器已有生效的 Service Worker，普通刷新仍会加载旧策略。请重新构建并部署前端，确保 `/index.html` 的预缓存哈希更新，或在每个受影响的浏览器中注销 VeloTrace 的 Service Worker，清空该源的 Cache Storage 后再刷新。
- **探索格**：`GET /api/v1/activities/heatmap/explorer` 按 14 级地图瓦片统计骑过的格子，给出已探索格数、最大连通区和最大正方形。
- **骑行途中照片**：在浏览器内读取照片 EXIF 的位置与拍摄时间，只保留骑行期间拍的照片，压缩后上传并标在地图上。

### 3. 活动详情（`/activity/:id`）
- **布局**：桌面端左侧地图 + 海拔剖面固定，右侧为核心指标和「分析 / 分段 / 装备」标签页；移动端地图与剖面在顶部。
- **三向联动**：海拔剖面与速度、心率、功率、踏频、坡度小图共享光标，悬停地图路线驱动图表标记；拖选区段后地图高亮并缩放到该段，显示距离、爬升、下降、平均坡度及均速 / 心率 / 功率。
- **地图**：底图为卫星（默认）、标准（Esri Topo）、暗黑（Esri Dark Gray）；2D / 3D 地形（AWS Terrarium DEM，垂直夸张 `1×` / `1.5×` / `2.2×`）；轨迹可按坡度、海拔、速度、心率、功率或单色着色；路线回放按真实时间推进（`30×`–`600×`），镜头有飞越、跟随、自由三种。
- **分析卡**：坡度分布、心率区间、Coggan 功率区间（用户 FTP）、训练卡（本次负荷、IF、功率曲线并叠加近 90 天最佳）。
- **隐私**：按活动的隐私设置先清空隐藏指标，再进入地图和图表。

### 4. 统计与训练
- **统计页（`/summary`）**：周 / 月 / 年 / 累计视图；指标卡与环比、里程走势、本期排行与之最、出发时段表盘、年度活动日历与累计曲线、运动类型对比；累计视图含 Eddington 数（公里与英里）。
- **训练页（`/training`）**：训练负荷与状态（体能 CTL 42 天、疲劳 ATL 7 天、状态 TSB），有功率时按 NP 与 FTP 计算 TSS，没有功率时按心率 TRIMP 估算；个人纪录与功率曲线（导入时计算各时长最佳功率，历史活动由定时任务补算）。

### 5. 骑行海报与影片
- **骑行海报（`/activity/:id/poster`）**：`4:5` / `1:1` / `9:16` / `16:9`；背景可选风格化地图、活动照片、本地照片或纯色；18 个可选数据字段与经典 / 爬坡 / 训练 / 极简模板；照片上可叠加 2D / 3D 轨迹；导出 PNG。**海报组图**（`/activity/:id/share-set`）一键生成 4 张 1080×1440 图片。
- **骑行实况（`/activity/:id/film`）**：根据轨迹、遥测和途中照片自动生成剪辑脚本，3D 卫星地形镜头，在浏览器内导出 MP4（30 / 60 帧）；纪录片 / 卡点快剪 / 爬坡专题模板、时间轴编辑、本机配乐卡点、沿途地名；可按录制时间融合运动相机实拍片段（含 VeloCut 导出的高光）。视频与配乐只在浏览器内处理，不上传。
- **同路线对比（`/activity/:id/compare`）与回顾影片（`/film/recap`）**：对比影片自动选出同路线的另一次骑行同场竞速；回顾影片支持年度、时间范围和多日旅行三种模式。

### 6. 数据同步与导入（VeloTrace 原生能力）
- **Strava 自动同步**（OAuth2 授权）
- **Garmin Connect 同步**
- **手动批量上传**：支持 `.gpx`、`.fit`、`.tcx` 轨迹文件
- **[Strava 导出包（ZIP）一键导入](docs/features/importing.md#importing-data-from-a-strava-bulk-export-beta)** 支持简体中文、繁体中文和英文表头。重复导入同一 ZIP 不会重复创建活动、装备或照片。
- 活动所有者可在详情页操作菜单选择**下载原件 / 导出 GPX**。`GET /api/v1/activities/{id}/file` 优先返回保留的 FIT、GPX 或 TCX 原文件。没有原文件时，各端根据 GPS 轨迹生成 GPX 1.1。服务器和桌面版还会写入与轨迹点时间戳匹配的海拔、心率、踏频、功率和温度数据。离线手机版的轨迹点仅包含 GPS 坐标和时间戳。原文件和轨迹都没有时返回 `404`。
- **重复活动**：同一次骑行从不同来源导入时，后导入的一份按开始时间标为隐藏；统计、训练与热力图只计一次，可在活动编辑中取消隐藏。

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 前端 | Vue 3.5 + TypeScript + Vite + Tailwind CSS v4 + shadcn-vue + TanStack Query + Pinia + motion-v |
| 地图与 3D | MapLibre GL JS（WebGL 热力图 / 3D 地形 / 回放）+ AWS Terrarium DEM + Esri 底图（卫星 / Topo / Dark Gray） |
| 图表 | Chart.js（统计、训练）+ uPlot（详情页剖面与指标图） |
| 影片 | Canvas 渲染 + Mediabunny（浏览器内视频解码与 MP4 导出） |
| 后端 | Python 3.13 + FastAPI + SQLAlchemy 2 + Alembic + PostgreSQL 18 |

---

## 桌面版（macOS / Windows）

单人本机使用可以不装 Docker：桌面版在自己的窗口中运行，自带 PostgreSQL，只监听 `127.0.0.1`，数据都留在本机，并能发现和启动同机安装的 VeloCut 和 VeloRealm。安装包在 [Releases](https://github.com/mihulejiang/velotrace/releases)，安装、首次启动与数据位置见 [项目主页 · 下载](https://mihulejiang.github.io/velotrace/#download)。macOS 应用使用本地签名，尚未经过 Apple 公证。Windows 安装包未签名，尚未在 Windows 实机验证。

---

## 手机版（iOS / Android，开发中）

基于 Capacitor 的手机端在本机离线运行：活动存在设备上的 SQLite 中，解析、指标计算与接口都在设备内完成，不需要服务器。可通过系统「打开方式 / 分享」导入 FIT、GPX、TCX 或 Strava 导出包（单个文件上限 500 MB，超限会提示）。目前只在 iOS 与 Android 模拟器上验证过，尚未在真机上验证，也未上架应用商店；与桌面或服务器之间的同步尚未实现。源码在 `mobile/`。

---

## 快速启动（Docker）

镜像 `ghcr.io/mihulejiang/velotrace` 由本仓库的 `docker-publish.yml` 构建，已包含前后端全部 VeloTrace 改动，无需在本地构建前端或挂载代码。

### 1. 准备环境变量

```bash
# 复制环境变量模板并按需修改数据库密码、SECRET_KEY 与 VELOTRACE_HOST
cp .env.example .env
```

### 2. 使用 Docker Compose 启动

可直接参考仓库自带的 [docker-compose.yml.example](./docker-compose.yml.example)，核心配置如下：

```yaml
services:
  velotrace:
    image: ghcr.io/mihulejiang/velotrace:latest
    env_file:
      - .env
    volumes:
      - ./backend/data:/app/backend/data
      - ./backend/logs:/app/backend/logs
    ports:
      - "8080:8080"
    depends_on:
      postgres:
        condition: service_healthy
    restart: unless-stopped
```

启动服务并访问 `http://localhost:8080`：

```bash
docker compose up -d
```

> 首次访问 `http://localhost:8080` 会进入初始化向导，创建你的管理员账号即可开始使用。  
> 本地改代码调试时，可额外挂载 `./backend/app:/app/backend` 与 `./frontend/dist:/app/frontend/dist:ro`（先在 `frontend/` 执行 `npm run build-only`），改完 `docker compose restart velotrace` 即可生效，不必重建镜像。

---

## 接入 Strava 自动同步

1. 前往 [Strava API Settings](https://www.strava.com/settings/api) 创建应用。
2. 将 **Authorization Callback Domain** 设为你的访问域名（本地使用填 `localhost`）。
3. 登录 VeloTrace→ 右上角账号菜单 → **设置 → 集成（Integrations）→ Strava**，填入 `Client ID` 与 `Client Secret` 并完成 OAuth 授权。
4. 授权后可在集成页面开启自动同步或手动触发历史活动拉取。

> **说明**：如果受 Strava 订阅或 API 限制，也可在同一菜单接入 **Garmin Connect**，或在首页直接拖拽上传 `.gpx` / `.fit` / `.tcx` 文件。

---

## 与 VeloCut 互通

VeloCut 是独立的骑行 vlog 剪辑工具。两端通过 HTTP 交换骑行数据和影片，桌面版还支持用应用链接唤起对方。

- **网页版**设置 `VELOCUT_URL`（如 `http://127.0.0.1:8765`）后，活动所有者可从详情页选择「用这次骑行剪 vlog」，打开 `VELOCUT_URL/?velotrace_activity=<活动 ID>`。后端将该地址的源加入 CSP 响应头的 `connect-src`。浏览器访问桥接接口还需页面的 `<meta>` 策略放行该源。非 HTTP(S) 地址会在启动时告警并忽略。
- **桌面版**与 VeloCut、VeloRealm 共用 [`Velo/instances` 实例注册表](docs/integrate/velocut-bridge.md#desktop-apps)。页面挂载和窗口重新获得焦点时，VeloTrace 会请求 `GET /api/v1/desktop/status?include_peer=1`，自动发现后启动的 VeloCut，无需刷新页面。也可通过 `velocut://` 直接启动已安装的 VeloCut。
- 安装 VeloRealm 后，打开自己有 GPS 轨迹的骑行，选择**在 VeloRealm 室内复骑**。桌面版通过 `velorealm://open?velotrace_activity=<活动 ID>` 打开这次骑行。
- **VeloCut → VeloTrace（浏览器桥接）**：骑行影片编辑器经 VeloCut 的 `/api/bridge/*` 读取高光片段（`highlights.json`，格式 `velocut.highlight-clips` v1，每段按 `recorded_at` UTC 时间对位、整段即一个镜头），并可把导出的影片送回 VeloCut 某一期。VeloCut 只接受本机来源或其 `VELOTRACE_URL` 的来源，见 [docs/integrate/velocut-bridge.md](docs/integrate/velocut-bridge.md)。
- **VeloCut → VeloTrace**：VeloCut 读取 `GET /api/v1/activities/{id}/ride-package`，得到活动摘要、合并后的轨迹点（含可选 `temperature_c`）以及可选的 `athlete` 指标（`ftp`、`max_heart_rate`、`weight_kg`），成片可回链到活动页。本地开启免登录模式（`LOCAL_AUTO_SIGN_IN_USERNAME`）时，VeloCut 自动用 `/auth/local-sign-in` 取令牌，无需配置；关闭免登录（如公网部署）时，改用活动所有者创建的 API Key（只需 `activities:read`）。
- 契约与兼容规则见 [docs/integrate/ride-package.md](docs/integrate/ride-package.md)。

## 二次开发指南

### 主要新增 / 修改模块

```text
backend/
├── app/core/middleware.py                            # CSP：MapLibre Worker、底图 / DEM 域名、VELOCUT_URL 源
├── app/modules/server_settings/constants.py          # 瓦片域名白名单
├── app/modules/activities/
│   ├── activity/heatmap_*.py                         # 热力图、路线预览接口
│   ├── activity/explorer_*.py                        # 探索格统计
│   ├── activity/eddington_*.py                       # Eddington 数
│   ├── activity_power_bests/                         # 各时长最佳功率、功率曲线、定时补算
│   └── activity_ride_package/                        # 给 VeloCut 的骑行数据包接口
├── app/alembic/versions/velotrace/                   # v0.21 基线之后新增的迁移（18–24），见其 README
└── tests/activities/                                 # 热力图、ride-package 等测试

frontend/src/features/
├── home/                                             # 首页轨迹墙与侧栏卡片
├── heatmap/                                          # /heatmap：足迹点、3D 轨迹、探索格、时间轴、照片导入
├── activities/                                       # 详情页地图、剖面、指标联动、坡度 / 功率区间
├── summary/                                          # /summary：统计看板、年度日历、Eddington
├── training/                                         # /training：训练负荷、功率曲线、个人纪录
├── poster/                                           # 骑行海报与海报组图
└── film/                                             # 骑行实况、对比、回顾影片与 VeloCut 桥接
```

### 常用研发命令

```bash
# 前端：格式化、类型检查、Lint 与单元测试
cd frontend
npm run format
npm run check
npm run build-only

# 后端接口变更后，从运行中的服务重新生成前端 OpenAPI TypeScript 类型
VELOTRACE_OPENAPI_SOURCE=http://localhost:8080/openapi.json npm run gen:api

# 后端单元测试（需 Python 3.13；python-magic 依赖系统库 libmagic，宿主机缺失时在容器内运行）
cd backend
uv run pytest tests/activities/test_heatmap.py
```

### 地图底图与 CSP 说明
- 所有内置底图与 3D DEM 均为免 API Key 公共服务：
  - `Esri World Imagery / Topo / Dark Gray`：`https://server.arcgisonline.com`
  - `AWS Terrarium DEM`：`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`
- 如需接入自建瓦片服务或其它第三方地图源，需同步更新 `backend/app/modules/server_settings/constants.py`、`docker/start.sh` 及 `frontend/vite.config.ts` 中的 `connect-src` 白名单。

---

## 开源协议

- 本项目遵循 **[AGPL-3.0](./LICENSE)** 开源协议。
