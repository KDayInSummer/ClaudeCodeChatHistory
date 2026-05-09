@echo off
echo 正在启动 Claude Code 对话查看器...
start /b node server.js
timeout /t 2 /nobreak >nul
powershell -Command "Start-Process 'http://localhost:8765'"
pause
