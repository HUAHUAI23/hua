#!/usr/bin/env bash
# 常驻调度与人工控制入口，详见 hua/docs/16-task-dispatch.md §4。
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
exec python3 -Bu hua/scripts/dispatch/controller.py "$@"
