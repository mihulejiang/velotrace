# 桌面版

桌面版在一台电脑上给一个人用：自带 PostgreSQL 和后端，只监听 `127.0.0.1`，数据全部留在本机，用系统默认浏览器打开界面。菜单栏（macOS）或托盘（Windows）图标提供「打开」「打开数据目录」「退出」。

## 安装

| 系统 | 安装包 |
| --- | --- |
| macOS 14 及以上（Apple 芯片） | `VeloTrace-<版本>-macos-arm64.dmg` |
| Windows 10 / 11（x64） | `VeloTrace-<版本>-windows-x64-setup.exe` |

安装包没有代码签名，首次打开系统会拦截：

- **macOS**：把 VeloTrace 拖进「应用程序」后打开；被拒绝时到「系统设置 → 隐私与安全性」点「仍要打开」。也可以执行一次 `xattr -dr com.apple.quarantine /Applications/VeloTrace.app`。
- **Windows**：SmartScreen 提示时点「更多信息 → 仍要运行」。安装不需要管理员权限，装在 `%LOCALAPPDATA%\Programs\VeloTrace`。

!!! note
    Windows 版尚未实测。

## 首次启动

首次启动会创建数据库，并打开带好一次性令牌的注册页，在那里创建账号即可；令牌也会写进数据目录的 `logs/`。之后打开即自动登录这个账号。默认端口 8080，被占用时顺延到下一个空闲端口。

## 数据目录

| 系统 | 默认位置 |
| --- | --- |
| macOS | `~/Library/Application Support/VeloTrace` |
| Windows | `%LOCALAPPDATA%\VeloTrace` |

目录里有 `pgdata/`（数据库）、`data/`（活动文件和媒体）、`logs/`、`backups/` 和 `secrets.json`（自动生成的密钥，不要外传）。换目录可在默认位置的 `launcher.json` 里设 `data_dir`，或设环境变量 `VELOTRACE_DATA_DIR`。

卸载不会删数据目录。备份时先退出 VeloTrace，再复制整个目录。新版本第一次打开旧数据库前，会先把 `pgdata/` 复制到 `backups/`，保留最近 3 份。

## 桌面模式的安全边界

启动器会设置 `DESKTOP_MODE=true`，只适合单人电脑：

- 只有一个活跃账号时免密登录。
- 认证 Cookie 不带 `Secure`，因为是本机 HTTP。
- 只响应 `Host` 为 `127.0.0.1` 或 `localhost` 的请求，其它返回 400，防止网页借 DNS 重绑定调用免密登录。

不要在别人能访问的服务器上开启 `DESKTOP_MODE`。
