# Docker 部署

镜像 `ghcr.io/mihulejiang/velotrace` 由仓库的 `docker-publish.yml` 构建，已包含全部前后端代码。

## 1. 准备环境变量

```bash
cp .env.example .env
```

按需修改数据库密码、密钥与访问地址，各变量的说明见 `.env.example`。

## 2. 启动

参考仓库里的 `docker-compose.yml.example`，核心配置：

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

```bash
docker compose up -d
```

打开 `http://localhost:8080`，首次访问会进入初始化向导，创建管理员账号即可。

## 接入 Strava

1. 在 [Strava API 设置](https://www.strava.com/settings/api) 创建应用，Authorization Callback Domain 填你的访问域名（本机填 `localhost`）。
2. 登录 VeloTrace → 设置 → 集成 → Strava，填入 Client ID 与 Client Secret 并完成授权。

也可以接 Garmin Connect，或直接上传 `.gpx` / `.fit` / `.tcx`。
