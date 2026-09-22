import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * 成员余额互斥锁：pg_advisory_xact_lock(hashtext(orgMemberId))。
 *
 * 余额语义是「Point.point ≡ SUM(active 流水)」，写入路径都是先聚合再覆盖写。
 * SQLite 时代靠单文件串行写天然安全；PG 下并发事务可能读到同一基准和，
 * 后写覆盖前写导致余额丢更新。此锁把同一成员的余额读改写按成员串行化，
 * 事务级作用域（提交/回滚自动释放），多实例/多连接同样生效。
 *
 * ⚠️ 必须在 prisma.$transaction 内、聚合之前调用。
 * 传入多个 id 时按字典序加锁，避免两批成员交叉加锁互等死锁。
 * 不同成员 hashtext 碰撞只会造成不必要的串行，不影响正确性。
 */
export async function lockBalance(
  client: Prisma.TransactionClient | PrismaClient,
  orgMemberIds: string | string[]
): Promise<void> {
  const ids = [...new Set(Array.isArray(orgMemberIds) ? orgMemberIds : [orgMemberIds])].sort();
  for (const id of ids) {
    // pg_advisory_xact_lock 返回 void，Prisma 无法反序列化，用 IS NULL 产出 boolean 列（锁照常生效）
    await client.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${id})) IS NULL AS locked`;
  }
}
