#!/usr/bin/env bash
# 雨课堂无头助手 - Linux 停止
set -u
cd "$(dirname "$0")"

PIDFILE="run.pid"

if [ ! -f "$PIDFILE" ]; then
  echo "[提示] 未找到 run.pid，尝试按进程名查找"
  PIDS=$(pgrep -f "node index.js" 2>/dev/null || true)
else
  PIDS=$(cat "$PIDFILE")
fi

if [ -z "$PIDS" ]; then
  echo "[提示] 助手未在运行"
  rm -f "$PIDFILE"
  exit 0
fi

for PID in $PIDS; do
  if kill -0 "$PID" 2>/dev/null; then
    echo "[停止] PID=$PID"
    kill "$PID" 2>/dev/null || true
  fi
done

# 等待退出，必要时强杀
sleep 2
for PID in $PIDS; do
  if kill -0 "$PID" 2>/dev/null; then
    echo "[强制停止] PID=$PID"
    kill -9 "$PID" 2>/dev/null || true
  fi
done

rm -f "$PIDFILE"
echo "[完成] 已停止"
