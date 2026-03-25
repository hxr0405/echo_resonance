@echo off
chcp 65001 >nul
echo ============================
echo   回响 - 启动服务
echo ============================
echo.

cd /d "%~dp0backend"
echo [1/2] 启动后端服务 (端口 3001)...
start "回响-后端" cmd /k "node server.js"

cd /d "%~dp0frontend"
echo [2/2] 启动前端服务 (端口 5173)...
start "回响-前端" cmd /k "npx vite --host"

echo.
echo 两个服务窗口已启动！
echo 前端地址: http://localhost:5173/
echo 后端地址: http://localhost:3001/
echo.
pause
