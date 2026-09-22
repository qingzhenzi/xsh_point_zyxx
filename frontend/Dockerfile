# 构建上下文 = 仓库根目录（compose 里 build.context: .）
# ===== 桌面端构建 =====
FROM node:24-alpine AS web-builder
WORKDIR /app

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/ .
RUN npm run build

# ===== 移动端构建（/m/ 子路径，BASE_URL 会写入路由与资源引用） =====
FROM node:24-alpine AS mobile-builder
WORKDIR /app

COPY frontend-mobile/package.json frontend-mobile/package-lock.json ./
RUN npm ci

COPY frontend-mobile/ .
RUN MOBILE_BASE=/m/ npm run build

# ===== 运行阶段（nginx 托管静态 + 反代 API） =====
FROM nginx:alpine
COPY --from=web-builder /app/dist /usr/share/nginx/html
COPY --from=mobile-builder /app/dist /usr/share/nginx/html/m
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
