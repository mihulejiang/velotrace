# VeloTrace

VeloTrace 是一个自托管的个人骑行平台：同步 Strava / Garmin Connect，上传 GPX / FIT / TCX，用热力图、3D 回放和多维图表看自己的每一次骑行，并能把骑行做成海报和影片，与 VeloCut 剪辑工具互通。

## 主要功能

| 模块 | 能做什么 |
| --- | --- |
| 首页 | 按月分组的轨迹墙，本周 / 本月对比上期，年度概览与目标 |
| 热力图 | 足迹点、发光轨迹、3D 轨迹三种模式；时间轴回放；探索格与最大正方形；骑行途中照片 |
| 活动详情 | 地图、海拔剖面与速度 / 心率 / 功率 / 踏频 / 坡度三向联动；2D / 3D 地形与路线回放；坡度、心率、功率区间 |
| 统计 | 周 / 月 / 年 / 累计视图，里程走势、年度日历、Eddington 数 |
| 训练 | 训练负荷（CTL / ATL / TSB）、功率曲线与个人纪录 |
| 海报与影片 | 骑行海报与海报组图；骑行实况、同路线对比、年度 / 旅行回顾影片，在浏览器内导出 MP4 |
| VeloCut 互通 | 一键把骑行数据交给 VeloCut 剪 vlog，VeloCut 的高光片段直接进骑行实况 |

## 开始使用

- [桌面版](desktop.md)：macOS / Windows 安装包，单人本机使用，不需要 Docker。
- [Docker 部署](docker.md)：在服务器或 NAS 上运行。
- [与 VeloCut 互通](velocut.md)：两边如何连接、交换哪些数据。

源码：[github.com/mihulejiang/velotrace](https://github.com/mihulejiang/velotrace)
