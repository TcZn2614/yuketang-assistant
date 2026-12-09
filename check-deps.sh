#!/usr/bin/env bash
# 检查 Playwright Chromium 的系统动态库依赖是否齐全
# 用法: ./check-deps.sh
set -u
cd "$(dirname "$0")"

echo "=== Chromium 依赖自检 ==="

# 1) 定位 chrome-headless-shell 二进制
BIN=""
CACHE="${HOME}/.cache/ms-playwright"
if [ -d "$CACHE" ]; then
  BIN=$(find "$CACHE" -type f -name 'chrome-headless-shell' -perm -u+x 2>/dev/null | head -n 1)
fi
# 找不到 headless shell 时试完整 chromium
if [ -z "$BIN" ] && [ -d "$CACHE" ]; then
  BIN=$(find "$CACHE" -type f -name 'chrome' -perm -u+x 2>/dev/null | head -n 1)
fi

if [ -z "$BIN" ]; then
  echo "[错误] 未找到 Playwright 浏览器二进制。"
  echo "        请先运行: npx playwright install chromium"
  echo "        搜索路径: $CACHE"
  exit 1
fi

echo "浏览器: $BIN"

if ! command -v ldd >/dev/null 2>&1; then
  echo "[错误] 系统缺少 ldd，无法检查。请安装: apt install libc-bin"
  exit 1
fi

# 2) 用 ldd 找出所有 "not found" 的库
MISSING=$(ldd "$BIN" 2>/dev/null | grep 'not found' | sed 's/^[[:space:]]*//' | sort -u)

if [ -z "$MISSING" ]; then
  echo "[OK] 所有动态库依赖齐全，可以运行 npm run login"
  exit 0
fi

echo ""
echo "[缺失] 以下系统库未安装："
echo "$MISSING" | sed 's/^/  - /'
echo ""
echo "[修复] 执行以下命令安装："
echo "  apt update"
echo "  apt install -y libnspr4 libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 \\"
echo "    libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \\"
echo "    libgbm1 libasound2 libpango-1.0-0 libcairo2 libatspi2.0-0 libx11-6 libxcb1"
echo ""
echo "装完后重新运行: ./check-deps.sh"
exit 2
