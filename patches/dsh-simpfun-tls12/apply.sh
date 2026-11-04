#!/usr/bin/env bash
# 给 dsh-simpfun 打上「Simpfun 请求固定 TLS 1.2」补丁，并重新构建 dist。
#
# 用法：
#   bash apply.sh [插件仓库路径]
# 默认路径：$HOME/Projects/Simpfun/dsh-simpfun
#
# 完成后需要重启 dsh web 才会加载新的 dist。
set -euo pipefail

REPO="${1:-$HOME/Projects/Simpfun/dsh-simpfun}"
SHIM_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/fetch-tls12.ts"

if [[ ! -f "$REPO/src/runtime.ts" ]]; then
  echo "找不到插件仓库：$REPO" >&2
  exit 1
fi

echo "==> 仓库：$REPO"

# 1. 放入 shim（已存在则覆盖，先备份一次旧版本）
cp "$REPO/src/core/fetch-tls12.ts" "$REPO/src/core/fetch-tls12.ts.bak" 2>/dev/null || true
cp "$SHIM_SRC" "$REPO/src/core/fetch-tls12.ts"
echo "==> 已写入 src/core/fetch-tls12.ts"

# 2. 改 runtime.ts：加 import + 给 SimpfunClient 注入 fetch
cp "$REPO/src/runtime.ts" "$REPO/src/runtime.ts.bak"
python3 - "$REPO/src/runtime.ts" <<'PY'
import sys

path = sys.argv[1]
source = open(path, encoding='utf-8').read()

if 'createTls12Fetch' in source:
    print('==> runtime.ts 已打过补丁，跳过')
    sys.exit(0)

anchor_import = "import { AuthManager, fileAuthStore } from './core/auth.js'"
if anchor_import not in source:
    sys.exit('runtime.ts 结构变化：找不到 auth 的 import 锚点，请手动修改')

source = source.replace(
    anchor_import,
    anchor_import + "\nimport { createTls12Fetch } from './core/fetch-tls12.js'",
    1,
)

anchor_client = "const client = new SimpfunClient({\n"
if anchor_client not in source:
    sys.exit('runtime.ts 结构变化：找不到 new SimpfunClient 锚点，请手动修改')

source = source.replace(
    anchor_client,
    anchor_client + "    fetch: createTls12Fetch(),\n",
    1,
)

open(path, 'w', encoding='utf-8').write(source)
print('==> runtime.ts 已注入 createTls12Fetch()')
PY

# 3. 类型检查 + 构建
cd "$REPO"
echo "==> 构建中（tsup）"
if [[ -f pnpm-lock.yaml ]] && command -v pnpm >/dev/null 2>&1; then
  pnpm run build
else
  npm run build
fi

echo
echo "==> 完成。dist 时间戳："
ls -l dist/index.js

echo
echo "下一步：重启 dsh web（关掉当前进程再照原样启动），然后让 agent 再调用一次 simpfun 工具验证。"
echo "回滚：cp src/runtime.ts.bak src/runtime.ts && 删除 src/core/fetch-tls12.ts，再跑一次 build。"
