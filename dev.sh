#!/usr/bin/env bash
# Linux development servers. Use Electron or Compose for the one-origin OHIF viewer.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"

mode=${1:-all}
if (( $# > 1 )) || [[ $mode != all && $mode != frontend && $mode != backend ]]; then
    echo "Usage: ./dev.sh [backend|frontend|all]" >&2
    exit 2
fi

if [[ $mode != frontend ]]; then
    python="${VIRTUAL_ENV:-$PWD/.venv}/bin/python"
    if [[ ! -x $python ]]; then
        echo "Activate the project virtual environment or install the backend in .venv." >&2
        exit 1
    fi
    backend_env=()
    if [[ -f .env.local ]]; then
        backend_env+=(--env-file .env.local)
    fi
    # Validate settings before the reload supervisor starts. Only share the mode with Next.
    RADSYSX_APP_MODE=$("$python" -c '
from dotenv import load_dotenv
from backend.clinical.config import ClinicalPlatformSettings
load_dotenv(".env.local")
print(ClinicalPlatformSettings().app_mode.value)
')
    export RADSYSX_APP_MODE
fi

if [[ $mode != backend ]]; then
    if [[ ! -x node_modules/.bin/next && ! -x frontend/node_modules/.bin/next ]]; then
        npm install --legacy-peer-deps
    fi
    export NEXT_PUBLIC_RADSYSX_APP_MODE="${NEXT_PUBLIC_RADSYSX_APP_MODE-${RADSYSX_APP_MODE-research}}"
    export NEXT_PUBLIC_BACKEND_URL="${NEXT_PUBLIC_BACKEND_URL-http://localhost:8000}"
fi

services=()
start_service() {
    setsid "$@" &
    services+=("$!")
}

stop_services() {
    trap - EXIT INT TERM
    for pid in "${services[@]}"; do
        kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    done
    wait || true
}

trap stop_services EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ $mode != frontend ]]; then
    echo "Starting FastAPI at http://localhost:8000"
    start_service "$python" -m uvicorn backend.server:app "${backend_env[@]}" \
        --host 127.0.0.1 --port 8000 --reload --reload-dir backend --no-access-log --log-level warning
fi
if [[ $mode != backend ]]; then
    echo "Starting Next.js at http://localhost:3000"
    start_service npm run dev --workspace frontend -- --hostname 127.0.0.1 --port 3000
fi
wait -n
