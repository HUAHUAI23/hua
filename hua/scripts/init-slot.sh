#!/usr/bin/env bash
# 由管理槽位的人执行。只初始化空目录，不接管已有克隆。
set -euo pipefail
slot=${1:?请指定 E5、E6 或 E7}
[[ "$slot" =~ ^E[567]$ ]] || exit 2
id="$slot-slot"
key="$HOME/.ssh/hua_${slot,,}_slot.pub"
dest="$HOME/pro/hua-mina/$slot/hua"
test -f "$key" && test -f "${key%.pub}" || { echo "找不到 $id 的签名密钥" >&2; exit 1; }
if [[ -e "$dest" || -L "$dest" ]]; then
  echo "$dest 已存在，未修改" >&2
  exit 1
fi
git clone --branch main https://github.com/HUAHUAI23/hua.git "$dest"
cd "$dest"
git config user.name "$id"
git config user.email HUAHUAI23@users.noreply.github.com
git config gpg.format ssh
git config user.signingkey "$key"
git config commit.gpgsign true
git config commit.template .github/commit-template.txt
source hua/scripts/engineer-env.sh "$slot" >/dev/null && pnpm install --frozen-lockfile
