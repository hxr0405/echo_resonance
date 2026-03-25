@echo off
chcp 65001 >nul
echo ============================
echo   回响 - Phase 2 验证测试
echo ============================
echo.

echo [测试1] 提交第1条：做决策别追求最优解，够用就好
curl -s -X POST http://localhost:3001/api/records -H "Content-Type: application/json; charset=utf-8" -d "{\"content\":\"做决策别追求最优解，够用就好\"}"
echo.
echo.

echo 等待3秒...
timeout /t 3 /nobreak >nul

echo [测试2] 提交第2条：产品定位不应该从功能出发
curl -s -X POST http://localhost:3001/api/records -H "Content-Type: application/json; charset=utf-8" -d "{\"content\":\"产品定位不应该从功能出发\"}"
echo.
echo.

echo 等待3秒...
timeout /t 3 /nobreak >nul

echo [测试3] 提交第3条：定位的本质是取舍（这条应该匹配到第2条）
curl -s -X POST http://localhost:3001/api/records -H "Content-Type: application/json; charset=utf-8" -d "{\"content\":\"定位的本质是取舍\"}"
echo.
echo.

echo ============================
echo 查看第3条返回结果中的 matches 字段：
echo - 如果 matches 有值 = 匹配成功，Phase 2 验证通过
echo - 如果 matches 为空 = 可能相似度未达阈值，属正常
echo ============================
echo.

echo [查询] 所有已存储的记录：
curl -s http://localhost:3001/api/records
echo.
echo.
pause
