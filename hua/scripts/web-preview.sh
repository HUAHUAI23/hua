#!/usr/bin/env bash
# 从仓库根目录启动，复用工程师的端口段，隔离预览数据和浏览器登录凭据。
set -euo pipefail
: "${HUA_HOME:?请先加载 engineer-env.sh}" "${HUA_WEB_PORT:?请先加载 engineer-env.sh}" "${HUA_ROLE:?请先加载 engineer-env.sh}"
export HUA_HOME="$HUA_HOME/web-preview"
export DSH_HOME="$HUA_HOME/dsh"
umask 077
mkdir -p "$DSH_HOME"

# 第一次准备底座。日常重启只重新打包 Hua 浏览器插件，Host 由 tsx 加载。
if [[ ! -f apps/web/dist/index.html || ! -f hua/packages/client/ui-layout/lib/types/index.js ]]; then
  pnpm run build:artifacts
fi
pnpm exec tsc-compat -b hua/packages/client/ui-*/tsconfig.json
node --input-type=module <<'JS'
import { globSync } from 'node:fs'
import { dirname } from 'node:path'
import { build } from 'tsdown'

await build({
  workspace: globSync('hua/packages/client/*/tsdown.config.ts').map(file => dirname(file)),
  configLoader: 'native',
  env: { DSH_BUILD_FACE: 'client' },
})
JS

# CLI 会从项目和用户的 .env 补齐未定义的变量，空值可阻止回填。
export HUA_PREVIEW_OPENAI_KEY=''
key_file="$HOME/pro/hua-mina/.hua-env/${HUA_ROLE}.preview-key"
if [[ -f "$key_file" ]]; then
  HUA_PREVIEW_OPENAI_KEY=$(<"$key_file")
fi
exec pnpm dsh hua --patch hua/scripts/web-preview.patch.yml \
  --patch apps/web/tests/pin-browse-picker.overlay.yml --host 127.0.0.1 --port "$HUA_WEB_PORT" --no-open
