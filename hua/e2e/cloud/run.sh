#!/usr/bin/env bash
# pg_virtualenv 为每次运行创建并销毁独立的 PostgreSQL 集群。
set -euo pipefail
cd "$(dirname "$0")/../../.."
unset PGHOST PGUSER PGDATABASE PGPORT PGSERVICE
export PGPORT
PGPORT=$(node --input-type=module -e "
  import { createServer } from 'node:net'
  const server = createServer().listen(0, '127.0.0.1', () => {
    console.log(server.address().port)
    server.close()
  })")
exec pg_virtualenv -t -v 16 bun --no-env-file hua/e2e/cloud/run.mjs
