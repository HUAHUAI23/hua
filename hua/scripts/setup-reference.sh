#!/usr/bin/env bash
# 准备 reference/dsh-base：harness 原始基线（标签 base/dsh-0.2.3-alpha.4）的只读检出。
# reference/mina 已直接存放在仓库中，无需准备。
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

echo "==> harness 原始基线（标签 base/dsh-0.2.3-alpha.4）"
if [ -d reference/dsh-base ]; then
  echo "    已存在，跳过"
else
  git worktree add --detach reference/dsh-base base/dsh-0.2.3-alpha.4
fi

echo "完成。参考代码说明见 reference/README.md"
