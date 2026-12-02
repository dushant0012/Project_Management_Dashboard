#!/usr/bin/env bash
# ── TDO Ops Dashboard — Start Script ──
# Starts both backend (FastAPI) and frontend (Vite) in one terminal.
# Prerequisites: Python 3.13+, Node.js 20+, npm

set -e

ROOT="$(cd "$(dirname "$0")" && pwd)"

# ── 1. Redis setup & start ──
echo "🔧 Checking Redis cache…"
REDIS_PID=""
if ! redis-cli ping >/dev/null 2>&1; then
  # Check standard WinGet path under Windows/Git Bash
  WIN_USER=$(cmd.exe /c "echo %USERNAME%" 2>/dev/null | tr -d '\r')
  REDIS_EXE="/c/Users/${WIN_USER}/AppData/Local/Microsoft/WinGet/Packages/taizod1024.redis-windows-fork_Microsoft.Winget.Source_8wekyb3d8bbwe/Redis-8.8.0-Windows-x64-msys2/redis-server.exe"
  REDIS_CONF="/c/Users/${WIN_USER}/AppData/Local/Microsoft/WinGet/Packages/taizod1024.redis-windows-fork_Microsoft.Winget.Source_8wekyb3d8bbwe/Redis-8.8.0-Windows-x64-msys2/redis.conf"

  if [ -f "$REDIS_EXE" ]; then
    echo "🚀 Starting Redis server locally…"
    "$REDIS_EXE" "$REDIS_CONF" >/dev/null 2>&1 &
    REDIS_PID=$!
    sleep 2
  else
    echo "⚠️  Redis is not running and native installation was not found. Cache will fallback to in-memory."
  fi
else
  echo "✅ Redis is already running."
fi

# ── 2. Backend setup ──
echo "🔧 Setting up backend…"
cd "$ROOT/backend"
if [ ! -d "venv" ]; then
  python3 -m venv venv
fi
source venv/bin/activate
pip install -q -r requirements.txt

# Copy .env if not present
if [ ! -f ".env" ] && [ -f "$ROOT/.env.example" ]; then
  cp "$ROOT/.env.example" .env
  echo "⚠️  Created .env from template — edit it with your real credentials"
fi

echo "🚀 Starting backend on http://localhost:8000…"
uvicorn main:app --host 0.0.0.0 --port 8000 --reload &
BACKEND_PID=$!

# ── 3. Frontend setup ──
echo "🔧 Setting up frontend…"
cd "$ROOT/frontend"
if [ ! -d "node_modules" ]; then
  npm install
fi

echo "🚀 Starting frontend on http://localhost:5173…"
npm run dev &
FRONTEND_PID=$!

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  ✅ TDO OS Dashboard is running!"
echo "  📺 Frontend:  http://localhost:5173"
echo "  🔌 Backend:   http://localhost:8000"
echo "  📖 API Docs:  http://localhost:8000/docs"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "  Press Ctrl+C to stop the servers"
echo ""

# Trap to kill all processes on Ctrl+C
trap 'echo "🛑 Stopping services..."; kill $BACKEND_PID $FRONTEND_PID $REDIS_PID 2>/dev/null; exit' INT TERM
wait

