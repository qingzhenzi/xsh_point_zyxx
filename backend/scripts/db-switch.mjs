/**
 * 数据库引擎切换脚本：在 SQLite / PostgreSQL 之间切换 prisma/schema.prisma 的 provider。
 *
 * 用法：
 *   node scripts/db-switch.mjs           # 查看当前 provider
 *   node scripts/db-switch.mjs sqlite    # 切到 SQLite（默认开发用）
 *   node scripts/db-switch.mjs postgres  # 切到 PostgreSQL（生产推荐）
 *
 * 切换后需同步修改 .env 的 DATABASE_URL，再执行：
 *   npx prisma db push        # （开发/快速建表）
 *   npx prisma migrate deploy # （生产，使用迁移历史）
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const schemaPath = path.join(process.cwd(), "prisma", "schema.prisma");
const arg = process.argv[2]?.toLowerCase();

const MAP = {
  sqlite: { provider: "sqlite", url: 'url      = env("DATABASE_URL")' },
  postgres: { provider: "postgresql", url: 'url      = env("DATABASE_URL")' },
};

const src = readFileSync(schemaPath, "utf8");
// 只匹配 datasource 块，避免被文件头注释里的 “provider="sqlite"” 误导
const dsMatch = /datasource\s+db\s*\{[\s\S]*?\}/.exec(src);
const dsBlock = dsMatch?.[0] ?? "";
const current = /provider\s*=\s*"(sqlite|postgresql)"/.exec(dsBlock)?.[1] ?? "?";

if (!arg) {
  console.log(`当前 provider: ${current}`);
  console.log("切换: node scripts/db-switch.mjs <sqlite|postgres>");
  process.exit(0);
}

const target = MAP[arg];
if (!target) {
  console.error(`未知引擎「${arg}」，可选: sqlite | postgres`);
  process.exit(1);
}

if (current === target.provider) {
  console.log(`已经是 ${current}，无需切换`);
  process.exit(0);
}

if (arg === "sqlite") {
  console.warn(
    "⚠ 当前 schema 使用 PostgreSQL 专有类型（@db.Text / String[]），切到 SQLite 后 prisma db push 会失败；仅历史 schema 适用。"
  );
}

if (!dsMatch) {
  console.error("未找到 datasource db 块，请手动检查 prisma/schema.prisma");
  process.exit(1);
}
const nextDs = dsBlock.replace(/provider\s*=\s*"(sqlite|postgresql)"/, `provider = "${target.provider}"`);
const next = src.replace(dsBlock, nextDs);
if (next === src) {
  console.error("未找到 datasource provider 行，请手动检查 prisma/schema.prisma");
  process.exit(1);
}
writeFileSync(schemaPath, next);
console.log(`已切换: ${current} → ${target.provider}`);
console.log("下一步：");
console.log("  1. 修改 .env 的 DATABASE_URL");
console.log("     SQLite:     DATABASE_URL=\"file:./dev.db\"");
console.log("     PostgreSQL: DATABASE_URL=\"postgresql://用户:密码@主机:5432/库名?schema=public\"");
console.log(`  2. npx prisma db push  （或生产用 npx prisma migrate deploy）`);
