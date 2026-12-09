#!/usr/bin/env bash
# 雨课堂无头助手 - Linux 后台启动
set -u
cd "$(dirname "$0")"

PIDFILE="run.pid"
LOGFILE="run.log"

echo "=== 雨课堂无头助手启动 ==="

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 node，请先安装 Node.js"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "[错误] 未安装依赖，请先执行: npm install"
  exit 1
fi

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  echo "[提示] 助手已在运行，PID=$(cat "$PIDFILE")"
  exit 0
fi

if [ ! -d user-data ]; then
  echo "[警告] 未找到登录态 user-data，请先执行: npm run login"
fi

nohup node index.js >> "$LOGFILE" 2>&1 &
echo $! > "$PIDFILE"
echo "[完成] 已后台启动，PID=$(cat "$PIDFILE")"
echo "[日志] tail -f $LOGFILE"
echo "[停止] ./stop.sh"
