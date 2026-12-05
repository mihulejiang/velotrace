# 与 VeloCut 互通

VeloCut 是骑行 vlog 剪辑工具（[github.com/mihulejiang/velocut](https://github.com/mihulejiang/velocut)）。两边只通过 HTTP 通信，不共享代码、不读对方目录。

## VeloTrace → VeloCut

- 服务端设置 `VELOCUT_URL`（如 `http://127.0.0.1:8765`）后，活动详情页对活动所有者显示「用这次骑行剪 vlog」。
- VeloCut 读取 `GET /api/v1/activities/{id}/ride-package`（骑行数据包：活动摘要与合并后的轨迹点），转成带心率、踏频、速度、功率的 GPX 作为遥测。
- 本机开启免登录模式时 VeloCut 自动取令牌；关闭时改用活动所有者创建的 API Key（只需 `activities:read`）。

## VeloCut → VeloTrace

- VeloCut 把一期的镜头导出为带 `highlights.json` 清单的高光片段，每段写入真实拍摄时间（`recorded_at`，UTC）。
- 骑行实况编辑器经 VeloCut 的 `/api/bridge/*` 直接读取这些片段，按时间落到路线上；导出的影片也能送回 VeloCut 某一期。
- VeloCut 只接受本机来源或其 `VELOTRACE_URL` 的请求。

## 桌面版自动发现

两个桌面版各自把运行地址写到实例登记目录（macOS `~/Library/Application Support/Velo/instances/`，Windows `%LOCALAPPDATA%\Velo\instances\`），对方读取后做健康检查再连接，端口顺延也能找到。显式设置的 `VELOCUT_URL` / `VELOTRACE_URL` 优先。

## 接口契约

完整字段与兼容规则见仓库内：

- `docs/integrate/ride-package.md`（`velotrace.ride-package` 第 1 版）
- `docs/integrate/velocut-bridge.md`（`velocut.highlight-clips` 第 1 版与 `velo.instance` 第 1 版）
