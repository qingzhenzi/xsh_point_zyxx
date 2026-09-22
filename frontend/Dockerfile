# 构建上下文 = 仓库根目录（compose 里 build.context: .）
# ===== 桌面端构建 =====
FROM node:24-alpine AS web-builder
WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ .
RUN npm run build

# ===== 移动端构建（/m/ 子路径，BASE_URL 会写入路由与资源引用） =====
# 注意：移动端 vite 别名 "@" → ../frontend/src（与桌面端共享核心源码），
# 所以必须把两个目录按真实相对布局摆放，前端源码也要拷进来。
FROM node:24-alpine AS mobile-builder
WORKDIR /src
COPY frontend/ ./frontend/

WORKDIR /src/frontend-mobile
COPY frontend-mobile/package.json frontend-mobile/package-lock.json ./
RUN npm ci

# 把依赖树挪到两级目录的公共祖先 /src/node_modules：
# 共享源码在 /src/frontend/src 下 import 时沿目录向上找 node_modules，
# 永远看不到隔壁的 frontend-mobile/node_modules（本地能跑是因为桌面端的 node_modules 兜底）
RUN mv node_modules /src/node_modules

COPY frontend-mobile/ .
RUN MOBILE_BASE=/m/ npm run build

# ===== 运行阶段（nginx 托管静态 + 反代 API） =====
FROM nginx:alpine
COPY --from=web-builder /app/dist /usr/share/nginx/html
COPY --from=mobile-builder /src/frontend-mobile/dist /usr/share/nginx/html/m
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
