#!/usr/bin/env bash
# 更新仓库的置顶进度总表。--preview 只打印正文。
set -euo pipefail
cd "$(dirname "$0")/../.."
exec python3 -B hua/scripts/dispatch/report.py "$@"
