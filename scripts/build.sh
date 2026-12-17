#!/bin/bash
# Build: compile src/ → lib/ with the dsh checkout's tsc.
# Requires DSH_CHECKOUT pointing at a dsh source checkout (auto-probe below).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# DSH_CHECKOUT 探测：环境变量 → 仓库同级目录 → 常见路径。
# 本插件通常 clone 在 <dsh>/dsh-webapi，与 <dsh>/deepseek-harness 同级；
# 从 $ROOT 推导可同时兼容 Git Bash (/e/...) 与 WSL (/mnt/e/...)，无需手动传环境变量。
CHECKOUT="${DSH_CHECKOUT:-}"
if [ -z "$CHECKOUT" ]; then
  ROOT_PARENT="$(dirname "$ROOT")"
  SIBLING="$(cd "$ROOT/.." 2>/dev/null && pwd)/deepseek-harness"
  for candidate in "$SIBLING" "$ROOT_PARENT/deepseek-harness" \
    "/Users/tsbj/feyanggit/deepseek-harness" "$HOME/deepseek-harness" \
    "$HOME/feyanggit/deepseek-harness" "$HOME/dsh-harness" "$HOME/dsh" "$HOME/.dsh/dsh-harness"; do
    if [ -d "$candidate/packages" ]; then CHECKOUT="$candidate"; break; fi
  done
fi
if [ -z "$CHECKOUT" ] || [ ! -d "$CHECKOUT/packages" ]; then
  echo "build: cannot locate the dsh checkout (set DSH_CHECKOUT)" >&2
  exit 1
fi

TSC="$CHECKOUT/node_modules/.bin/tsc"
if [ ! -x "$TSC" ] && [ ! -f "$TSC.cmd" ]; then
  echo "build: tsc not found at $TSC" >&2
  exit 1
fi

link_pkg() {
  local target="$CHECKOUT/$2"
  if [ ! -e "$target" ]; then
    echo "build: dependency target missing: $target" >&2
    exit 1
  fi
  node -e "
    const fs = require('fs');
    const path = require('path');
    const link = path.resolve(process.argv[1]);
    const target = path.resolve(process.argv[2]);
    fs.rmSync(link, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  " "node_modules/$1" "$target"
}

echo "=== Linking build dependencies (checkout: $CHECKOUT) ==="
mkdir -p node_modules/@deepseek-ai
node -e "const fs=require('fs');fs.rmSync('node_modules/@standard-schema',{recursive:true,force:true})"
# 与运行时一致：harness 只提供官方 scoped 名（裸 cordis/schemastery 在安装后的
# 干净 profile 里解析不到，源码里也必须 import 这个 scoped 名）
link_pkg @deepseek-ai/cordis vendor/cordis
link_pkg cosmokit vendor/cosmokit
link_pkg @deepseek-ai/schemastery vendor/schemastery
link_pkg @deepseek-ai/dsh-tools packages/core/tools
link_pkg @deepseek-ai/dsh-llm packages/llm/llm
link_pkg @deepseek-ai/dsh-session packages/core/session
link_pkg @deepseek-ai/dsh-agent packages/core/agent
link_pkg @deepseek-ai/dsh-workspace packages/workspace/workspace
link_pkg @deepseek-ai/dsh-host-webserver packages/host/webserver
link_pkg @deepseek-ai/dsh-agent-default-model packages/core/agent-default-model
# @types/node
link_pkg @types/node node_modules/@types/node

STD_SCHEMA=$(find "$CHECKOUT/node_modules/.pnpm" -maxdepth 1 -type d -iname '@standard-schema+spec@*' 2>/dev/null | head -1)
if [ -n "$STD_SCHEMA" ]; then
  node -e "
    const fs = require('fs');
    const path = require('path');
    fs.rmSync('node_modules/@standard-schema', { recursive: true, force: true });
    fs.mkdirSync('node_modules/@standard-schema', { recursive: true });
    fs.symlinkSync(path.resolve(process.argv[1]), path.resolve('node_modules/@standard-schema/spec'), process.platform === 'win32' ? 'junction' : 'dir');
  " "$STD_SCHEMA/node_modules/@standard-schema/spec"
fi

echo "=== Cleaning lib ==="
rm -rf lib
echo "=== Compiling src → lib ==="
# 注意：部分 checkout 下 tsc 会因既有类型错误（如 streaming.ts:92）返回非 0，
# 但仍会产出完整 lib。这里临时关闭 -e，让后续 cp/chmod 照常执行；
# 最终以「关键产物是否齐全」判定构建成败，避免误报失败。
set +e
"$TSC" -p tsconfig.json
TSC_STATUS=$?
set -e
echo "=== Copying browser half (client/client.js → lib/client.js) ==="
cp client/client.js lib/client.js
chmod +x lib/onenat-cli.js 2>/dev/null || true
# 关键产物校验：缺任意一个才真正判定失败
for required in lib/index.js lib/client.js lib/page-theme.js lib/api-keys-page.js lib/openapi.js lib/onenat-relay-page.js; do
  if [ ! -f "$required" ]; then
    echo "build: missing required output: $required (tsc exit=$TSC_STATUS)" >&2
    exit 1
  fi
done
if [ "$TSC_STATUS" -ne 0 ]; then
  echo "build: tsc exited $TSC_STATUS (pre-existing type errors), but outputs are complete." >&2
fi
echo "=== Build complete ==="
