@echo off
chcp 65001 >nul
echo ============================
echo   回响 - 重置数据 + 启动服务
echo ============================
echo.

:: 先杀掉可能在跑的 node 进程
taskkill /f /im node.exe >nul 2>&1
echo 已停止旧服务

:: 删除旧数据库（重启后会自动重建）
del /q "%~dp0backend\echo.db" >nul 2>&1
echo 已清除旧数据

timeout /t 2 /nobreak >nul

:: 启动后端
cd /d "%~dp0backend"
start "回响-后端" cmd /k "node server.js"

:: 启动前端
cd /d "%~dp0frontend"
start "回响-前端" cmd /k "npx vite --host"

echo.
echo ============================
echo   服务已启动！
echo   前端: http://localhost:5173/
echo   后端: http://localhost:3001/
echo ============================
echo.
echo 请在浏览器打开 http://localhost:5173/ 测试
echo.
pause
