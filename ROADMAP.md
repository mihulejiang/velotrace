# 路线图

VeloTrace（骑迹）是 [Endurain](https://github.com/endurain-project/endurain) 的个人骑行向分支。这里只列本分支的方向，不是排期；没有写日期的条目都不代表承诺时间。

## 已实现

- **骑行为中心的界面**：导航、首页轨迹墙与侧栏对比卡片、单用户本地免登录模式。
- **地图**：轨迹热力图（原始 GPS 点、类型筛选、骑行途中照片）、探索格与 Eddington 数、3D 地形与路线回放、活动详情地图与剖面、指标联动。
- **分析与训练**：多维遥测图、坡度与功率区间（用户 FTP）、训练负荷、功率曲线与个人纪录、批量修正运动类型。
- **分享与影片**：骑行海报；骑行实况（浏览器内导出 MP4，可融合实拍片段、时间轴编辑、风格模板、配乐卡点、沿途地名）、同路线对比与年度 / 多日回顾影片。
- **与 VeloCut 互通**（VeloCut 为独立仓库的骑行 vlog 剪辑工具，两边只经 HTTP 通信）：骑行数据包接口 `ride-package` 与活动页"用这次骑行剪 vlog"入口（[docs/integrate/ride-package.md](docs/integrate/ride-package.md)）；浏览器桥接，骑行实况直接读取 VeloCut 导出的高光片段，并把成片送回 VeloCut（[docs/integrate/velocut-bridge.md](docs/integrate/velocut-bridge.md)）。

## 不在计划内

- 社交与通知：本分支已移除相关入口与残留界面，上游路线图中的帖子、评论、点赞、赛事、挑战与 ActivityPub 联邦也不跟进。

## 上游

- 本分支基于上游 Endurain v0.21.0，遵循 AGPL-3.0。本分支独有的数据库迁移单独放在 `backend/app/alembic/versions/velotrace/`，合并上游时见该目录的 README。
