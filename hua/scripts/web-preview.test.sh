#!/usr/bin/env bash
# 在仓库根目录运行。跳过构建和服务启动，用 CLI 的环境加载器验证预览密钥来源。
set -euo pipefail
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
export HOME="$sandbox/home" HUA_HOME="$sandbox/data" HUA_ROLE=E2 HUA_WEB_PORT=3301
export HUA_PREVIEW_OPENAI_KEY=inherited
export NODE_BIN="$(command -v node)" PREVIEW_PROJECT="$sandbox/project"
keys="$HOME/pro/hua-mina/.hua-env"
user_home="$HUA_HOME/web-preview/dsh"
mkdir -p "$keys" "$user_home" "$PREVIEW_PROJECT" "$sandbox/bin"
ln -s /bin/true "$sandbox/bin/node"
cat > "$sandbox/bin/pnpm" <<'SH'
#!/usr/bin/env bash
[[ $1 == dsh ]] || exit 0
exec "$NODE_BIN" --import tsx/esm --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { loadLayeredEnv } from './packages/boot/app-boot/src/index.ts'

loadLayeredEnv('dsh', process.env.PREVIEW_PROJECT)
assert.equal(process.env.HUA_PREVIEW_OPENAI_KEY, process.env.EXPECTED_KEY)
JS
SH
chmod +x "$sandbox/bin/pnpm"
export PATH="$sandbox/bin:$PATH"

echo HUA_PREVIEW_OPENAI_KEY=project > "$PREVIEW_PROJECT/.env"
EXPECTED_KEY='' bash hua/scripts/web-preview.sh
mv "$PREVIEW_PROJECT/.env" "$user_home/.env"
EXPECTED_KEY='' bash hua/scripts/web-preview.sh
echo role > "$keys/E2.preview-key"
EXPECTED_KEY=role bash hua/scripts/web-preview.sh
