# VeloTrace · 骑迹

VeloTrace（骑迹）是基于开源自托管运动追踪平台 [Endurain](https://github.com/endurain-project/endurain)（v0.21.0）二次开发的骑行轨迹 3D 可视化与多维分析平台：原生支持 Strava / Garmin Connect 自动同步与 GPX / FIT / TCX 上传，并新增**骑行轨迹热力图**、**3D 地形与动态路线回放**、**多维度遥测与统计图表**。

---

## 核心功能

### 1. 骑行轨迹热力图（`/heatmap`）
- **后端聚合接口**：新增 `GET /api/v1/activities/heatmap`，按当前用户权限隔离，支持按日期区间、运动大类（骑行 / 跑步 / 徒步）和具体活动类型筛选，并自动按单条轨迹抽稀以兼顾多轨迹渲染性能。
- **WebGL 渲染**：基于 MapLibre GL JS，支持「热力 + 轨迹 / 纯热力图 / 发光轨迹」切换、热力强度与半径实时调节。
- **3D 与多底图**：一键切换 2D / 3D 地形，内置 4 套免 API Key 底图（骑行图 CyclOSM、标准 Esri Topo、暗黑 Esri Dark Gray、卫星 Esri World Imagery）。
- **交互钻取**：点击任意轨迹或下方列表，高亮路线并弹出摘要卡片，一键进入该次骑行的 3D 回放与多维图表页。

### 2. 3D 地形与动态路线动画（`/activity/:id`）
- **免 Key 3D 地形**：集成 AWS Open Data Terrarium RGB DEM 与山体阴影，支持 2D / 3D 切换及垂直夸张倍率（`1×` / `1.5×` / `2.2×`）。
- **多指标轨迹着色**：轨迹线可按 **坡度 / 海拔 / 速度 / 心率 / 功率 / 单色** 动态分段着色，并附实时图例。
- **Relive 风格动态回放**：支持播放 / 暂停 / 重置、进度条拖拽、`1×`–`25×` 倍速、3 种镜头模式（`3D 飞越` / `跟随` / `自由`）以及实时遥测 HUD（距离、海拔、坡度、速度、心率、功率、踏频）。

### 3. 多维度图表分析
- **单次活动详情页（`/activity/:id`）**
  - **多维度遥测联动图**：同图叠加海拔、坡度、速度、心率、功率、踏频，支持滚轮缩放 / 拖拽，并与上方 3D 地图光标双向联动。
  - **坡度分布分析**：自动统计爬坡 / 平路 / 下坡距离占比、最陡坡度与平均爬坡坡度。
  - **Coggan 功率区间（Z1–Z7）**：基于活动或用户 FTP 计算 7 个功率区间的时长与占比分布。
- **周期汇总统计页（`/summary`）**
  - **周期多维趋势图**：按周 / 月 / 年 / 全部切换，查看距离、爬升、时长、卡路里、活动数的柱状 / 折线趋势。
  - **运动类型对比**：横向柱状图对比各运动类型贡献。
  - **单次表现走势**：双轴展示每次活动的距离与平均速度 / 心率 / 功率变化。

### 4. 数据同步与导入（Endurain 原生能力）
- **Strava 自动同步**（OAuth2 授权）
- **Garmin Connect 同步**
- **手动批量上传**：支持 `.gpx`、`.fit`、`.tcx` 轨迹文件

---

## 技术栈

| 层级 | 技术选型 |
| --- | --- |
| 前端 | Vue 3.5 + TypeScript + Vite + Tailwind CSS v4 + shadcn-vue + TanStack Query + Pinia |
| 地图与 3D | MapLibre GL JS（WebGL 热力图 / 3D 地形 / 动画）+ AWS Terrarium DEM + CyclOSM / Esri 底图 |
| 图表 | Chart.js + chartjs-plugin-zoom |
| 后端 | Python 3.13 + FastAPI + SQLAlchemy 2 + Alembic + PostgreSQL 18 |

---

## 快速启动（Docker）

### 1. 准备环境变量与前端产物

```bash
# 1) 复制环境变量模板并按需修改数据库密码、SECRET_KEY 与 ENDURAIN_HOST
cp .env.example .env

# 2) 安装并构建前端（包含 MapLibre Worker 与最新热力图/3D/图表界面）
cd frontend
npm ci
npm run build-only
cd ..
```

### 2. 使用 Docker Compose 启动

可直接参考仓库自带的 [docker-compose.yml.example](./docker-compose.yml.example)，在 `velotrace` 服务的 `volumes` 中挂载本地代码与构建产物即可运行本分支改动：

```yaml
services:
  velotrace:
    image: ghcr.io/endurain-project/endurain:latest
    env_file:
      - .env
    volumes:
      - ./backend/app:/app/backend
      - ./frontend/dist:/app/frontend/dist:ro
      - ./docker/start.sh:/docker-entrypoint.d/start.sh:ro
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
> 修改前端代码后，重新执行 `npm run build-only` 并 `docker compose restart velotrace` 即可生效。

---

## 接入 Strava 自动同步

1. 前往 [Strava API Settings](https://www.strava.com/settings/api) 创建应用。
2. 将 **Authorization Callback Domain** 设为你的访问域名（本地使用填 `localhost`）。
3. 登录 VeloTrace（骑迹）→ 右上角账号菜单 → **设置 → 集成（Integrations）→ Strava**，填入 `Client ID` 与 `Client Secret` 并完成 OAuth 授权。
4. 授权后可在集成页面开启自动同步或手动触发历史活动拉取。

> **说明**：如果受 Strava 订阅或 API 限制，也可在同一菜单接入 **Garmin Connect**，或在首页直接拖拽上传 `.gpx` / `.fit` / `.tcx` 文件。

---

## 与 VeloCut 互通

VeloCut 是独立仓库的骑行 vlog 剪辑工具。两边只通过 HTTP 通信，不共享代码，也不读对方的目录：

- **VeloTrace → VeloCut**：服务端设置 `VELOCUT_URL`（如 `http://127.0.0.1:8765`）后，活动详情页对活动所有者显示"用这次骑行剪 vlog"，打开 `VELOCUT_URL/?velotrace_activity=<活动 ID>`；未设置时不显示。同时该地址的源（scheme://host:port）会加入页面 CSP 的 `connect-src`，浏览器才能直连 VeloCut 的桥接接口；不是 http(s) 地址时启动时告警并忽略。
- **VeloCut → VeloTrace（浏览器桥接）**：骑行影片编辑器经 VeloCut 的 `/api/bridge/*` 读取高光片段（`highlights.json`，格式 `velocut.highlight-clips` v1，每段按 `recorded_at` UTC 时间对位、整段即一个镜头），并可把导出的影片送回 VeloCut 某一期。VeloCut 只接受本机来源或其 `VELOTRACE_URL` 的来源，见 [docs/integrate/velocut-bridge.md](docs/integrate/velocut-bridge.md)。
- **VeloCut → VeloTrace**：VeloCut 读取 `GET /api/v1/activities/{id}/ride-package`，得到活动摘要和合并后的轨迹点，成片可回链到活动页。本地开启免登录模式（`LOCAL_AUTO_SIGN_IN_USERNAME`）时，VeloCut 自动用 `/auth/local-sign-in` 取令牌，无需配置；关闭免登录（如公网部署）时，改用活动所有者创建的 API Key（只需 `activities:read`）。
- 契约与兼容规则见 [docs/integrate/ride-package.md](docs/integrate/ride-package.md)。

## 二次开发指南

### 主要新增 / 修改模块

```text
backend/
├── app/api.py                                        # 注册 /api/v1/activities/heatmap 路由
├── app/core/middleware.py                            # CSP 放行 MapLibre Worker 与底图/DEM 域名
├── app/modules/server_settings/constants.py          # 瓦片域名白名单（CyclOSM / Esri / Terrarium）
├── app/modules/activities/activity/
│   ├── heatmap_router.py                             # GET /api/v1/activities/heatmap
│   ├── heatmap_service.py                            # 坐标过滤与等距抽稀聚合
│   ├── heatmap_crud.py                               # 用户范围活动查询
│   └── heatmap_schema.py                             # Pydantic 响应模型
└── tests/activities/test_heatmap.py                  # 热力图抽稀与接口测试

frontend/
├── vite.config.ts                                    # 生产构建 fallback CSP
└── src/
    ├── features/heatmap/                             # /heatmap 页面、查询与服务封装
    ├── features/activities/
    │   ├── components/Activity3DMap.vue              # 3D 地形 + 着色 + 动态回放 + HUD
    │   ├── components/ActivityMultiMetricChart.vue   # 多指标叠加缩放与地图联动图
    │   ├── components/ActivityGradeCard.vue          # 爬坡/平路/下坡分段统计
    │   ├── components/ActivityPowerZones.vue         # Coggan Z1–Z7 功率区间
    │   └── utils/{map3d.ts,trackTelemetry.ts}        # MapLibre 加载器、底图预设与遥测计算
    ├── features/summary/components/SummaryAnalyticsCharts.vue  # 周期多维统计图表
    └── i18n/locales/{en,zh-Hans}/                    # 中英文界面文案
```

### 常用研发命令

```bash
# 前端：格式化、类型检查、Lint 与单元测试
cd frontend
npm run format
npm run check
npm run build-only

# 后端接口变更后，从运行中的服务重新生成前端 OpenAPI TypeScript 类型
ENDURAIN_OPENAPI_SOURCE=http://localhost:8080/openapi.json npm run gen:api

# 后端单元测试（需 Python 3.13 环境或容器内运行）
cd backend
uv run pytest tests/activities/test_heatmap.py
```

### 地图底图与 CSP 说明
- 所有内置底图与 3D DEM 均为免 API Key 公共服务：
  - `CyclOSM`：`https://{a,b,c}.tile-cyclosm.openstreetmap.fr`
  - `Esri Topo / Dark Gray / World Imagery`：`https://server.arcgisonline.com`
  - `AWS Terrarium DEM`：`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`
- 如需接入自建瓦片服务或其它第三方地图源，需同步更新 `backend/app/modules/server_settings/constants.py`、`docker/start.sh` 及 `frontend/vite.config.ts` 中的 `connect-src` 白名单。

---

## 上游项目与开源协议

- 本项目基于 [endurain-project/endurain](https://github.com/endurain-project/endurain) 构建，遵循 **[AGPL-3.0](./LICENSE)** 开源协议。
- Endurain® 商标归原作者 João Vitória Silva 所有，详情见 [TRADEMARK.md](./TRADEMARK.md)。
