@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在啟動 粵日通 YueJP 本地伺服器 (http://localhost:8765)...
start "" http://localhost:8765
python server.py 8765
pause
