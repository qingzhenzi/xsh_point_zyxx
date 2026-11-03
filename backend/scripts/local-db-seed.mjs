// ============================================================
// 本地测试库种子：在脱敏克隆库上注入一个可登录、且有数据的测试管理员。
// 用法：npx tsx scripts/local-db-seed.mjs <DATABASE_URL>
//
// 做了三件事：
//   1. upsert 测试账号 admin@example.com / admin123（bcrypt 本地生成，生产永远没有这个账号）
//   2. 挑「成员最多」的已克隆组织，把测试管理员挂进去：
//      - org_user：授予全部组织级权限键（走真实 RBAC，而不是作弊的 "*"）
//      - org_member：绑定账号，这样「我的积分/我的日程」这类自我查询也能测
//   3. 若库里没有任何带成员的组织（空库/只有 seed 的组织），才建一个空的本地测试组织兜底
//
// 幂等：重复执行不会重复插入，只会把权限/启用状态拉回预期值。
// ============================================================
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { ORG_PERM_KEYS, MEMBER_PERM_KEYS } from "../src/lib/permissions";

const [, , dbUrl] = process.argv;
if (!dbUrl) { console.error("用法: npx tsx scripts/local-db-seed.mjs <DATABASE_URL>"); process.exit(1); }

const EMAIL = "admin@example.com";
const PASSWORD = "admin123";
const LOCAL_ORG_ID = "local_test_org_0001";

const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
await prisma.$connect();
try {
  const passwordHash = await bcrypt.hash(PASSWORD, 10);

  const user = await prisma.user.upsert({
    where: { email: EMAIL },
    update: { prems: "admin", active: true, tokenVersion: 0, passwordHash },
    create: { name: "本地管理员", email: EMAIL, passwordHash, prems: "admin", active: true },
  });
  console.log(`测试账号就绪：${EMAIL} / ${PASSWORD}（userId=${user.id}）`);

  // 挑数据最多的克隆组织（成员数优先，其次流水数）
  const candidates = await prisma.org.findMany({
    where: { active: true, id: { not: LOCAL_ORG_ID } },
    select: { id: true, name: true, _count: { select: { orgMembers: true } } },
  });
  candidates.sort((a, b) => b._count.orgMembers - a._count.orgMembers);
  const rich = candidates.find((o) => o._count.orgMembers > 0);

  if (rich) {
    const orgUser = await prisma.orgUser.upsert({
      where: { orgId_userId: { orgId: rich.id, userId: user.id } },
      update: { permissions: JSON.stringify(ORG_PERM_KEYS), active: true },
      create: { orgId: rich.id, userId: user.id, permissions: JSON.stringify(ORG_PERM_KEYS), active: true },
    });
    const member = await prisma.orgMember.upsert({
      where: { orgId_userId: { orgId: rich.id, userId: user.id } },
      update: { active: true, permissions: JSON.stringify(MEMBER_PERM_KEYS) },
      create: {
        orgId: rich.id,
        userId: user.id,
        name: "本地管理员",
        active: true,
        permissions: JSON.stringify(MEMBER_PERM_KEYS),
      },
    });
    console.log(`数据组织：${rich.name}（${rich.id}，${rich._count.orgMembers} 名成员）`);
    console.log(`  org_user=${orgUser.id} 已授 ${ORG_PERM_KEYS.length} 个组织级权限键`);
    console.log(`  org_member=${member.id} 已绑定账号（「我的积分/我的日程」可用）`);

    // 给测试账号造两条待处理日程：日程提交/「完成失败」/执行前二次编辑 这类用例
    // 只有「我的日程」有数据才测得到；幂等（按标题查重）。
    const seedSchedules = ["E2E 值日检查", "E2E 巡查任务"];
    for (const title of seedSchedules) {
      const exists = await prisma.schedule.findFirst({
        where: { orgId: rich.id, orgMemberId: member.id, title },
      });
      if (exists) continue;
      await prisma.schedule.create({
        data: { orgId: rich.id, orgMemberId: member.id, title, status: "pending", active: true },
      });
    }
    console.log(`  已准备待处理日程：${seedSchedules.join(" / ")}`);
  } else {
    const existing = await prisma.org.findUnique({ where: { id: LOCAL_ORG_ID } });
    if (!existing) {
      await prisma.org.create({
        data: { id: LOCAL_ORG_ID, name: "本地测试组织", ownerUserId: user.id, active: true, publicStats: false },
      });
    }
    console.log(`空库兜底：已创建本地测试组织 ${LOCAL_ORG_ID}（owner=${user.id}）`);
  }
} finally {
  await prisma.$disconnect();
}
