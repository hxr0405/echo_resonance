#!/bin/bash
# 回响 - 服务器部署脚本
# 在服务器上执行此脚本即可完成部署

echo "=============================="
echo "  回响 - 开始部署"
echo "=============================="

# 1. 安装 Node.js（如果没有）
if ! command -v node &> /dev/null; then
  echo "[1/5] 安装 Node.js..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
else
  echo "[1/5] Node.js 已安装: $(node -v)"
fi

# 2. 进入项目目录
cd /opt/echo-app || { echo "项目目录不存在"; exit 1; }

# 3. 安装依赖
echo "[2/5] 安装后端依赖..."
cd backend && npm install --production && cd ..

echo "[3/5] 安装前端依赖并构建..."
cd frontend && npm install && npm run build && cd ..

# 4. 安装 PM2（进程管理，保持服务常驻）
echo "[4/5] 配置进程管理..."
npm install -g pm2 2>/dev/null
pm2 delete echo-app 2>/dev/null
pm2 start backend/server.js --name echo-app
pm2 save
pm2 startup

# 5. 完成
echo ""
echo "=============================="
echo "  部署完成！"
echo "  访问地址: http://8.163.51.202:3001"
echo "=============================="
