/**
 * JSON → PostgreSQL 全量导入（迁移到 PostgreSQL 的第二步）
 *
 * ⚠️ 前置条件：schema.prisma 的 provider 已改为 "postgresql"，且已执行
 *    `npx prisma db push`（建表 + 重新生成客户端）。
 *
 * 用法：npm run db:load [dump路径] [--fresh] [--dry-run]
 *   --fresh    导入前清空目标库全部表（危险操作，会删除现有数据）
 *   --dry-run  只打印导入计划（拓扑序 + 行数），不连接/不写入
 *
 * 实现要点：
 * - 按 Dmmf 关联计算拓扑序插入：被引用的表先插，普通（非超管）账号也能满足外键约束
 * - 同时尝试 SET session_replication_role = replica 关闭外键触发器（compose 的 PG 账号是超管，可用；
 *   存在外键环时必须有它才能插入）
 * - DateTime 字段从 ISO 字符串还原为 Date；每 200 行一批 createMany；逐表校验行数
 */
import { readFileSync } from "node:fs";
import { PrismaClient, Prisma } from "@prisma/client";

const args = process.argv.slice(2);
const dumpPath = args.find((a) => !a.startsWith("--")) || "prisma/data-dump.json";
const fresh = args.includes("--fresh");
const dryRun = args.includes("--dry-run");
const CHUNK = 200;

type Dump = { dumpedAt: string; counts: Record<string, number>; data: Record<string, Record<string, unknown>[]> };

const dump: Dump = JSON.parse(readFileSync(dumpPath, "utf8"));
const dumpModels = Object.keys(dump.data);

/** 从 datamodel DMMF 取「模型 → 其引用的模型」依赖关系（仅标量外键字段有效） */
const modelMeta = Prisma.dmmf.datamodel.models;
const deps = new Map<string, string[]>();
for (const m of modelMeta) {
  const refs = new Set<string>();
  for (const f of m.fields) {
    if (f.kind === "object" && f.relationFromFields?.length && f.relationToFields?.length) refs.add(f.type);
  }
  deps.set(m.name, [...refs]);
}

/** Kahn 拓扑排序：返回被依赖者在前（先插）的顺序；有环返回 null */
function topoOrder(models: string[]): string[] | null {
  const set = new Set(models);
  const indeg = new Map<string, number>(models.map((m) => [m, 0]));
  const outEdges = new Map<string, string[]>(models.map((m) => [m, [] as string[]]));
  for (const [m, ds] of deps) {
    if (!set.has(m)) continue;
    for (const d of ds) {
      if (!set.has(d)) continue; // 引用了未导出的模型（理论不该发生）
      indeg.set(m, (indeg.get(m) ?? 0) + 1);
      outEdges.get(d)!.push(m);
    }
  }
  const queue = models.filter((m) => (indeg.get(m) ?? 0) === 0);
  const order: string[] = [];
  while (queue.length) {
    const m = queue.shift()!;
    order.push(m);
    for (const next of outEdges.get(m) ?? []) {
      const left = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, left);
      if (left === 0) queue.push(next);
    }
  }
  return order.length === models.length ? order : null;
}

const order = topoOrder(dumpModels);
console.log(`dump: ${dumpPath}（导出于 ${dump.dumpedAt}），共 ${dumpModels.length} 张表`);
console.log(`导入顺序（拓扑）: ${order?.join(" → ") ?? "(存在外键环，需依赖 session_replication_role)"}`);

/** 还原行数据：DateTime ISO 字符串 → Date */
function revive(model: string, rows: Record<string, unknown>[]) {
  const dateFields = modelMeta
    .find((m) => m.name === model)!
    .fields.filter((f) => f.kind === "scalar" && f.type === "DateTime")
    .map((f) => f.name);
  if (!dateFields.length) return rows;
  return rows.map((r) => {
    const row = { ...r };
    for (const f of dateFields) if (row[f] != null) row[f] = new Date(row[f] as string);
    return row;
  });
}

if (dryRun) {
  for (const m of order ?? dumpModels) console.log(`  ${m}: ${dump.counts[m] ?? 0} 行`);
  console.log("✅ dry-run 完成，未连接数据库");
  process.exit(0);
}

if (!order) {
  console.error("❌ 模型间存在外键环，且非 dry-run：必须以数据库超管账号运行（需要 session_replication_role 权限）");
  process.exit(1);
}

const prisma = new PrismaClient();
let fkOff = false;

/** 尝试关闭外键触发器（超管可用）；失败不阻断 —— 拓扑序本身已满足无环外键 */
async function tryDisableFk(): Promise<boolean> {
  try {
    await prisma.$queryRawUnsafe("SET session_replication_role = replica");
    return true;
  } catch (e) {
    console.warn(`⚠ 无法 SET session_replication_role（${e instanceof Error ? e.message.split("\n")[0] : e}），改用拓扑序插入`);
    return false;
  }
}

async function main(order: string[]) {
  fkOff = await tryDisableFk();

  // 非空表检查 / --fresh 清库（逆拓扑序删除，防外键拦截）
  const nonEmpty: string[] = [];
  for (const m of order) if ((await (prisma as any)[m].count()) > 0) nonEmpty.push(m);
  if (nonEmpty.length) {
    if (!fresh) {
      console.error(`❌ 目标库以下表非空：${nonEmpty.join(", ")}。\n   空库直接导入；确要覆盖请加 --fresh（会先删除全部数据）`);
      process.exit(1);
    }
    console.log(`--fresh：清空 ${order.length} 张表（逆拓扑序）…`);
    for (const m of [...order].reverse()) {
      await (prisma as any)[m].deleteMany({});
    }
  }

  // 逐表分批导入
  for (const m of order) {
    const rows = revive(m, dump.data[m] ?? []);
    if (!rows.length) continue;
    for (let i = 0; i < rows.length; i += CHUNK) {
      await (prisma as any)[m].createMany({ data: rows.slice(i, i + CHUNK) });
    }
    const done = dump.counts[m] ?? 0;
    console.log(`  ${m}: ${done} 行 ✓`);
  }

  // 行数校验
  let mismatch = 0;
  for (const m of order) {
    const want = dump.counts[m] ?? 0;
    const got = await (prisma as any)[m].count();
    if (got !== want) {
      mismatch++;
      console.error(`  ✗ ${m}: 期望 ${want} 行，实际 ${got} 行`);
    }
  }
  console.log(mismatch ? `❌ ${mismatch} 张表行数不一致` : `✅ 导入完成，${order.length} 张表行数全部一致`);
  process.exitCode = mismatch ? 1 : 0;
}

main(order)
  .catch((e) => {
    console.error("❌ 导入失败:", e);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (fkOff) await prisma.$queryRawUnsafe("SET session_replication_role = DEFAULT").catch(() => {});
    await prisma.$disconnect();
  });
