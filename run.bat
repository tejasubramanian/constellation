@echo off
cd /d "%~dp0"
if not exist .venv python -m venv .venv
call .venv\Scripts\activate
pip install -q -r requirements.txt
cd backend
echo Constellation running at http://127.0.0.1:8000
python -m uvicorn main:app --reload --port 8000
