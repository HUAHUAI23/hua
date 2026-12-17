#!/usr/bin/env bash
# 默认更新置顶进度总表，--project 更新计划表，--preview 只打印预览。
set -euo pipefail
cd "$(dirname "$0")/../.."
exec python3 -B hua/scripts/dispatch/report.py "$@"
