#!/bin/bash

# This script is used in VeloTrace's demo instance.

# This script restores the Postgres database from a backup by replacing
# the current postgres data folder with a backup copy. It also stops
# and restarts the Docker containers. Logs are also cleared.

# To schedule this script to run daily at midnight, add the following line
# to your crontab (edit crontab with `crontab -e`):
# 0 0 * * * /opt/containers/velotrace/restore_postgres.sh >> /opt/containers/velotrace/restore_logfile.log 2>&1

set -euo pipefail

DEPLOY_DIR="${VELOTRACE_DEPLOY_DIR:-/opt/containers/velotrace}"
cd "$DEPLOY_DIR"

if [ ! -d postgres_backup ]; then
    echo "No postgres_backup directory in $PWD" >&2
    exit 1
fi
if [ ! -f compose.yaml ] && [ ! -f compose.yml ] && [ ! -f docker-compose.yaml ] && [ ! -f docker-compose.yml ]; then
    echo "No Compose file in $PWD" >&2
    exit 1
fi

rm -f restore_logfile.log

echo "Stopping Docker containers..."
docker compose down

echo "Removing postgres folder..."
rm -rf postgres

echo "Removing app.log..."
rm -f logs/app.log

echo "Copying postgres_backup to postgres..."
cp -R postgres_backup postgres

echo "Starting Docker containers..."
docker compose up -d

echo "Done! Containers are now running."
