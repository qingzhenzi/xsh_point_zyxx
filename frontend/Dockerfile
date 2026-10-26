# 构建上下文 = 仓库根目录（compose 里 build.context: .）
# ===== 桌面端（独立镜像，根路径部署） =====
FROM node:24.22.1-alpine AS builder
WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ .

# 构建时可注入 API 地址：--build-arg VITE_API_BASE=https://api.example.com
# 默认 "/api" = 同源相对路径，走本容器 nginx 的 /api/ 反代（BACKEND_UPSTREAM 决定实际后端）
ARG VITE_API_BASE=/api
ENV VITE_API_BASE=$VITE_API_BASE
RUN npm run build

# ===== 运行阶段（nginx 托管静态 + 反代 API） =====
FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY frontend/nginx.conf.template /etc/nginx/templates/default.conf.template
ENV BACKEND_UPSTREAM=http://backend:3000
EXPOSE 80
