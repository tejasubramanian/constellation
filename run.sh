#!/usr/bin/env bash
# One command: creates a virtualenv, installs dependencies, starts the app.
set -e
cd "$(dirname "$0")"
[ -d .venv ] || python3 -m venv .venv
. .venv/bin/activate
pip install -q -r requirements.txt
cd backend
echo "Constellation running at http://127.0.0.1:8000"
exec python -m uvicorn main:app --reload --port 8000
