#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
for app in "/Applications/聊天导出助手.app" "$HOME/Applications/聊天导出助手.app" \
  "weflow/apps/desktop/release-studio/mac-$(uname -m)/聊天导出助手.app" \
  "weflow/apps/desktop/release-studio/mac/聊天导出助手.app"; do
  if [[ -d "$app" ]]; then
    open "$app"
    exit 0
  fi
done
/bin/bash ./build-macos.command
for app in weflow/apps/desktop/release-studio/mac*/聊天导出助手.app; do
  if [[ -d "$app" ]]; then
    open "$app"
    exit 0
  fi
done
echo "请解压 dist 目录中与本机架构对应的 zip。"
exit 1
