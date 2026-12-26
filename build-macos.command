#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@24/bin:/usr/local/opt/node@24/bin:/Library/Frameworks/Python.framework/Versions/3.12/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ "$(uname -s)" != Darwin ]]; then
  echo "请在 macOS 上运行此脚本。"
  exit 1
fi
if ! command -v python3.12 >/dev/null || ! command -v npm >/dev/null ||
   ! node -e "if(process.versions.node.split('.')[0] !== '24')process.exit(1)"; then
  echo "请安装 Python 3.12 以及带 npm 的 Node.js 24，然后重新运行。"
  exit 1
fi
export PYTHONUTF8=1 CI=true
export ALPHA_CACHE_TASK_ROOT="$PWD/weflow"
mkdir -p .build/node-tools dist
python3.12 -m venv .build/mac
python="$PWD/.build/mac/bin/python"
"$python" -m pip install -r requirements-worker.txt
"$python" -m pip check
machine="$("$python" -c 'import platform;print(platform.machine())')"
arch="$(node -p 'process.arch')"
case "$machine-$arch" in
  arm64-arm64|x86_64-x64) ;;
  *) echo "请使用同架构的 Python 和 Node.js 构建。"; exit 1 ;;
esac
npm install --no-fund --no-audit --ignore-scripts --save-exact --prefix .build/node-tools pnpm@11.5.2 playwright-core@1.66.1
(
  cd weflow
  node ../.build/node-tools/node_modules/pnpm/bin/pnpm.cjs install --frozen-lockfile
  node apps/desktop/node_modules/electron/install.js
  npm --prefix apps/desktop run typecheck
)
"$python" -m PyInstaller --noconfirm --workpath .build/pyinstaller-mac \
  --distpath weflow/apps/desktop/resources/studio archive_worker.spec
npm --prefix weflow run studio:build
if [[ "${1:-}" == "--verify" ]]; then
  npm --prefix weflow test
  "$python" -m unittest discover -s tests -p 'test_*.py'
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test tests/test-weflow.mjs tests/test-input.mjs
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/test-studio.mjs
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON tests/test-archive-e2e.mjs
fi
node weflow/apps/desktop/tools/pack-studio.cjs
artifact="聊天导出助手-mac-$arch.zip"
cp "weflow/apps/desktop/release-studio/$artifact" "dist/$artifact"
printf '已生成 %s\n' "$PWD/dist/$artifact"
