import { PrismaClient } from "@prisma/client";

// 开发环境热更新时复用连接，避免连接数爆掉
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma = globalForPrisma.prisma ?? new PrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
