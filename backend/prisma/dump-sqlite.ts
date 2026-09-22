/**
 * SQLite → JSON 全量导出（迁移到 PostgreSQL 的第一步）
 *
 * ⚠️ 必须在 schema.prisma 的 provider 还是为 "sqlite" 时执行（导出用的是 SQLite 客户端）。
 *
 * 用法：npm run db:dump [输出路径]   （默认 prisma/data-dump.json）
 *
 * 说明：
 * - 导出全部模型的全部行（主键 cuid 原样保留，导入后数据不变）
 * - DateTime 序列化为 ISO 字符串，Json 字段保持对象，BigInt 转字符串（当前 schema 无 BigInt）
 * - 导出文件含真实用户数据：已加入 .gitignore / .dockerignore，不要提交或打进镜像
 */
import { writeFileSync } from "node:fs";
import { PrismaClient, Prisma } from "@prisma/client";

const prisma = new PrismaClient();
const outPath = process.argv[2] || "prisma/data-dump.json";

async function main() {
  const models = Prisma.dmmf.datamodel.models.map((m) => m.name);
  const data: Record<string, unknown[]> = {};
  const counts: Record<string, number> = {};
  for (const name of models) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = await (prisma as any)[name].findMany();
    data[name] = rows;
    counts[name] = rows.length;
    console.log(`  ${name}: ${rows.length}`);
  }

  writeFileSync(
    outPath,
    JSON.stringify({ dumpedAt: new Date().toISOString(), counts, data }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)
  );

  console.log(`\n✅ 已导出 ${models.length} 张表、共 ${Object.values(counts).reduce((s, n) => s + n, 0)} 行 → ${outPath}`);
}

main()
  .catch((e) => {
    console.error("❌ 导出失败:", e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
