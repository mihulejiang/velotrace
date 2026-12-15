# Bare-Metal Installation Guide

This guide explains how to install **VeloTrace** bare-metal on Debian without Docker.

## Platform requirements

- Python 3.13 or newer (`requires-python` in `backend/pyproject.toml`).
- glibc 2.27 or newer on x86_64 and aarch64. The locked dependencies (`numpy`, `pillow`, `psycopg-binary`) ship prebuilt wheels for `manylinux_2_27` and later, so an older libc falls back to building them from source.
- On musl (Alpine, the Docker image), musl 1.2 or newer (`musllinux_1_2`).

These floors come from the wheels in `backend/uv.lock`; recheck them when dependencies are updated.

## 1. Install Required Dependencies

```bash
apt install -y \
  build-essential \
  git \
  curl \
  python3-dev
```

## 2. Install Required Runtime Tools

Install the required tools from their official sources:

- uv (Python) → https://docs.astral.sh/uv/
- Node.js 24 → https://nodejs.org/en/download
- PostgreSQL 18 → https://www.postgresql.org/download/

## 3. Download VeloTrace Release

Run the following command to download and unpack the latest release.

```bash
mkdir -p /path/to/velotrace
cd /path/to/velotrace

TAG=$(curl -s https://api.github.com/repos/mihulejiang/velotrace/releases | grep -oP '"tag_name": "\K([^"]+)' | head -n 1)
curl -L "https://github.com/mihulejiang/velotrace/archive/refs/tags/$TAG.tar.gz" \
  | tar xz
EXTRACTED=$(ls -d velotrace-*)
shopt -s dotglob
mv "$EXTRACTED"/* .
shopt -u dotglob
rm -rf "$EXTRACTED"
```

## 4. Create Environment Configuration

Prepare data storage.

```bash
mkdir -p /path/to/velotrace_data/{data,logs}
```

Copy the provided example.

```bash
cp /path/to/velotrace/.env.example /path/to/velotrace/.env
```

Run these commands separately and copy each result into the matching variable in `.env`.

```bash
openssl rand -hex 32 # SECRET_KEY
openssl rand -base64 32 # FERNET_KEY
```

Edit `.env` file.

```bash
nano /path/to/velotrace/.env
```

Adjust the environment variables and set keys. You definitely have to adjust `FRONTEND_DIR`, `BACKEND_DIR` and `DB_HOST`.  
Environment variables are explained in the [Environment Variables Guide](advanced-setup.md).

```env
DB_HOST=localhost
BACKEND_DIR="/path/to/velotrace/backend/app"
FRONTEND_DIR="/path/to/velotrace/frontend/dist"
DATA_DIR="/path/to/velotrace_data/data"
LOGS_DIR="/path/to/velotrace_data/logs"
```

## 5. Build the Frontend

```bash
cd /path/to/velotrace/frontend
npm ci
npm run build
```

Create `env.js` after each build. Edit the URL if you use a reverse proxy.

```bash
cat << 'EOF' > /path/to/velotrace/frontend/dist/env.js
window.env = {
  VELOTRACE_HOST: "http://YOUR_SERVER_IP:8080",
};
EOF
```

**Optional community heatmap preset.** Add `COMMUNITY_HEATMAP_PATH: "/rides/{z}/{x}/{y}.png"` to `window.env` in `frontend/dist/env.js` and serve the tiles at that same-origin path through your reverse proxy. The backend variable alone cannot set the preset. Bare-metal installs skip `docker/start.sh`, and only desktop mode (`DESKTOP_MODE=true`) generates `/env.js` dynamically.

## 6. Set Up the Backend

```bash
cd /path/to/velotrace/backend

uv sync --no-dev
```

## 7. Setup Postgres Database

Run the following commands to create a PostgreSQL user and database for VeloTrace:

```bash
sudo -u postgres createuser -P velotrace
sudo -u postgres createdb -O velotrace velotrace
```

Check that the PostgreSQL client and server encodings are set to UTF-8.

```bash
sudo -u postgres psql -c "SHOW client_encoding;"
sudo -u postgres psql -c "SHOW server_encoding;"
```

If either value is SQL_ASCII, set UTF-8 explicitly for the user and the database.

```bash
sudo -u postgres psql -c "ALTER ROLE velotrace SET client_encoding = 'UTF8';"
sudo -u postgres psql -c "ALTER DATABASE velotrace SET client_encoding = 'UTF8';"
```

This ensures that all connections to the velotrace database default to proper UTF-8 encoding.

## 8. Systemd Service

This is an example how you could set up your systemd service.

```bash
cat << 'EOF' > /etc/systemd/system/velotrace.service
[Unit]
Description=VeloTrace FastAPI Backend
After=network.target postgresql.service

[Service]
WorkingDirectory=/path/to/velotrace/backend/app
EnvironmentFile=/path/to/velotrace/.env
ExecStart=/path/to/velotrace/backend/.venv/bin/uvicorn main:app --host 0.0.0.0 --port 8080
Restart=always
RestartSec=5
User=root
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
```

Enable and start the service.

```bash
systemctl daemon-reload
systemctl enable velotrace
systemctl start velotrace
```

## 9. (Optional) Reverse Proxy with Nginx

If you want to serve VeloTrace over HTTPS on a standard domain, you can put Nginx in
front of the service. VeloTrace serves **both** the frontend and the API from the same
origin (the uvicorn process on port `8080`), so a single `location /` is enough — you
do **not** need a separate `location` block for the backend or for static assets.

```conf
# Redirect plain HTTP to HTTPS
server {
    listen 80;
    listen [::]:80;
    server_name velotrace.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;

    server_name velotrace.yourdomain.com;

    # Adjust to your certificate paths
    ssl_certificate     /etc/letsencrypt/live/velotrace.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/velotrace.yourdomain.com/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;

    # VeloTrace accepts large uploads (activity files, bulk imports, media).
    # Nginx defaults to 1m, which causes 413 errors — raise it generously.
    client_max_body_size 2000m;

    location / {
        include            proxy_params;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade $http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_pass         http://127.0.0.1:8080;
    }
}
```

When running behind a reverse proxy, make sure `VELOTRACE_HOST` in `env.js` (step 5) and
in your `.env` match the public URL (e.g. `https://velotrace.yourdomain.com`). Set
`TRUSTED_PROXIES` in your `.env` to the address of the proxy (for example `127.0.0.1`), so
VeloTrace reads the client address from `X-Forwarded-For` only when it comes from the proxy.
`BEHIND_PROXY` is read only by the container entrypoint, so it has no effect here. Uvicorn
honours the forwarded protocol headers by default, but only from `127.0.0.1` and `::1`. If
the proxy runs on another address, set `FORWARDED_ALLOW_IPS` to that address in your `.env`.

## 10. Update to a new version of VeloTrace.

Remove old version and get the latest.

```bash
systemctl stop velotrace
rm -rf /path/to/velotrace/*
cd /path/to/velotrace

TAG=$(curl -s https://api.github.com/repos/mihulejiang/velotrace/releases | grep -oP '"tag_name": "\K([^"]+)' | head -n 1)
curl -L "https://github.com/mihulejiang/velotrace/archive/refs/tags/$TAG.tar.gz" \
  | tar xz
EXTRACTED=$(ls -d velotrace-*)
shopt -s dotglob
mv "$EXTRACTED"/* .
shopt -u dotglob
rm -rf "$EXTRACTED"
```

Build the Frontend.

```bash
cd /path/to/velotrace/frontend
npm ci
npm run build
```

Set Up the Backend.

```bash
cd /path/to/velotrace/backend
uv sync --no-dev
```

start the service.

```bash
systemctl start velotrace
```
