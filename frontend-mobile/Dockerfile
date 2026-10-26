# 构建上下文 = 仓库根目录（compose 里 build.context: .）
# 注意：移动端 vite 别名 "@" → ../frontend/src（与桌面端共享核心源码），
# 所以必须把两个目录按真实相对布局摆放，前端源码也要拷进来。
FROM node:24.22.1-alpine AS builder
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

# 构建时可注入 API 地址：--build-arg VITE_API_BASE=https://api.example.com
# 默认 "/api" = 同源相对路径，走本容器 nginx 的 /api/ 反代（BACKEND_UPSTREAM 决定实际后端）
ARG VITE_API_BASE=/api
ENV VITE_API_BASE=$VITE_API_BASE

# 部署基路径：独立部署默认 "/"（根路径）；放在 APISIX/nginx 统一入口的 /m/ 子路径下时，
# 构建时注入 MOBILE_BASE=/m/（HTML/资源/manifest/PWA scope 全部按 /m/ 生成）
ARG MOBILE_BASE=/
ENV MOBILE_BASE=$MOBILE_BASE
RUN npm run build

# ===== 运行阶段（nginx 托管静态 + 反代 API） =====
FROM nginx:alpine
COPY --from=builder /src/frontend-mobile/dist /usr/share/nginx/html
COPY frontend-mobile/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV BACKEND_UPSTREAM=http://backend:3000
EXPOSE 80
