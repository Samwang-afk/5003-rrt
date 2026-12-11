#!/bin/bash
# 在 macOS 上把 5003-rrt-macos-arm64 目录打成 .dmg（含正确可执行权限）
# 用法：bash make-dmg.sh [目录名]
set -euo pipefail

SRC="${1:-5003-rrt-macos-arm64}"
[ -d "$SRC" ] || { echo "找不到目录：$SRC"; exit 1; }

NAME="5003-rrt"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cp -R "$SRC" "$STAGE/$NAME"
chmod +x "$STAGE/$NAME/安装.command"

# 可选：同时放一份未压缩的 node 目录，省掉首次解压等待（体积 +90MB）
# tar -xzf "$STAGE/$NAME/node-official.tar.gz" -C "$STAGE/$NAME"

rm -f "$NAME.dmg"
hdiutil create -volname "5003 RRT" -srcfolder "$STAGE/$NAME" -ov -format UDZO "$NAME.dmg"
echo
echo "已生成：$(pwd)/$NAME.dmg"
ls -lh "$NAME.dmg"
echo
echo "同事双击挂载后，双击里面的 安装.command 即可。"
