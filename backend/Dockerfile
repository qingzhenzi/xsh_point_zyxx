# ===== 构建阶段 =====
# Node 24.22.1 = 2026-10-21 安全版，修复 Brotli 解码器 RCE（CVE-2026-111497）
FROM node:24.22.1-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

COPY . .

# 生产环境切换 PostgreSQL（开发用 SQLite）
RUN sed -i 's/provider = "sqlite"/provider = "postgresql"/' prisma/schema.prisma \
  && npx prisma generate \
  && npm run build

# ===== 运行阶段 =====
FROM node:24.22.1-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/bin/user-cli /usr/local/bin/user-cli
RUN chmod +x /usr/local/bin/user-cli

EXPOSE 3000

# 启动前同步数据库结构（正式生产建议改用 `npx prisma migrate deploy`）
CMD ["sh", "-c", "npx prisma db push && npm run start"]
