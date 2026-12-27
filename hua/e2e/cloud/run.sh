#!/usr/bin/env bash
# pg_virtualenv 为每次运行创建并销毁独立的 PostgreSQL 集群。
set -euo pipefail
cd "$(dirname "$0")/../../.."
# 全量检查已在桌面验收之前准备带校验值的 FFmpeg。
if [[ -z ${HUA_FFMPEG_ROOT:-} && -n ${RUNNER_TEMP:-} ]]; then export HUA_FFMPEG_ROOT="$RUNNER_TEMP/hua-ffmpeg"; fi
: "${HUA_FFMPEG_ROOT:?请按 hua/e2e/README.md 准备 FFmpeg}"
# 网关也要解码供应商返回的图片和视频。提前检查固定版本及其共享库。
"$HUA_FFMPEG_ROOT/bin/ffmpeg" -version >/dev/null
unset PGHOST PGUSER PGDATABASE PGPORT PGSERVICE
export PGPORT
PGPORT=$(node --input-type=module -e "
  import { createServer } from 'node:net'
  const server = createServer().listen(0, '127.0.0.1', () => {
    console.log(server.address().port)
    server.close()
  })")
exec pg_virtualenv -t -v 16 bun --no-env-file hua/e2e/cloud/run.mjs
