import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

// 首次部署引导密码：可用环境变量覆盖，默认仅为本地开发提供已知凭据
const SEED_SUPERADMIN_PASSWORD = process.env.SEED_SUPERADMIN_PASSWORD || "admin123";
const SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "admin123";
const SEED_USER_PASSWORD = process.env.SEED_USER_PASSWORD || "user123";

async function main() {
  console.log("开始初始化数据...");
  if (SEED_SUPERADMIN_PASSWORD === "admin123") {
    console.warn("⚠ 使用默认引导密码 admin123，仅限本地开发；生产环境请设置 SEED_*_PASSWORD 环境变量并在首登后修改");
  }

  // ===== 系统用户 =====
  const superadmin = await upsertUser(
    "superadmin@example.com",
    "超级管理员",
    SEED_SUPERADMIN_PASSWORD,
    "superadmin",
    "系统超级管理员，拥有全部权限"
  );
  const admin = await upsertUser(
    "admin@example.com",
    "管理员",
    SEED_ADMIN_PASSWORD,
    "admin",
    "管理员账号"
  );
  const user = await upsertUser(
    "user@example.com",
    "普通用户",
    SEED_USER_PASSWORD,
    "user",
    "普通用户账号"
  );

  // ===== 示例组织 =====
  let org = await prisma.org.findFirst({ where: { name: "示例组织" } });
  if (!org) {
    org = await prisma.org.create({
      data: {
        name: "示例组织",
        description: "演示用组织",
        ownerUserId: admin.id,
      },
    });
    console.log("  创建组织:", org.name);
  }

  // ===== 组织成员 =====
  const zhangsan = await upsertOrgUser(org.id, "张三", user.id, "绑定系统用户 user");
  await upsertOrgUser(org.id, "李四", null, "纯组织内成员（无系统账号）");

  // ===== 工作模板（人员做什么工作） =====
  const guard = await upsertWorkTemplate(org.id, "门卫", "负责出入登记与巡查");
  const clerk = await upsertWorkTemplate(org.id, "文员", "负责文书与档案管理");

  // ===== 组预设 =====
  let group = await prisma.groupPreset.findFirst({
    where: { orgId: org.id, name: "第一组" },
  });
  if (!group) {
    group = await prisma.groupPreset.create({
      data: { orgId: org.id, name: "第一组", description: "示例小组" },
    });
    console.log("  创建组:", group.name);
  }

  // ===== 组成员（张三 → 第一组 → 门卫） =====
  const member = await prisma.groupMember.findFirst({
    where: { orgMemberId: zhangsan.id, groupId: group.id, workTemplateId: guard.id },
  });
  if (!member) {
    await prisma.groupMember.create({
      data: { orgId: org.id, orgMemberId: zhangsan.id, groupId: group.id, workTemplateId: guard.id },
    });
    console.log("  添加组成员: 张三 → 第一组 → 门卫");
  }

  // ===== 积分模板 =====
  await upsertPointTemplate(org.id, "日常加分", 10, "日常表现加分", guard.id);
  await upsertPointTemplate(org.id, "扣分", -5, "违规扣分", clerk.id);

  // ===== 时段配置（上午/中午/下午） =====
  const slots: Array<[string, string, string, number]> = [
    ["上午", "08:00", "12:00", 1],
    ["中午", "12:00", "14:00", 2],
    ["下午", "14:00", "18:00", 3],
  ];
  for (const [name, start, end, sort] of slots) {
    const existing = await prisma.timeSlot.findFirst({ where: { orgId: org.id, name } });
    if (!existing) {
      await prisma.timeSlot.create({
        data: { orgId: org.id, name, startTime: start, endTime: end, sort },
      });
      console.log("  创建时段:", name);
    }
  }

  // ===== 公告 =====
  const sysAlert = await prisma.alert.findFirst({
    where: { orgId: null, content: "欢迎使用本系统" },
  });
  if (!sysAlert) {
    await prisma.alert.create({
      data: { orgId: null, content: "欢迎使用本系统", active: true },
    });
    console.log("  创建系统公告");
  }

  const orgAlert = await prisma.alert.findFirst({
    where: { orgId: org.id, content: "示例组织公告" },
  });
  if (!orgAlert) {
    await prisma.alert.create({
      data: { orgId: org.id, content: "示例组织公告", active: true },
    });
    console.log("  创建组织公告");
  }

  console.log("\n========== 初始化完成 ==========");
  console.log("测试账号：");
  console.log(`  超管: superadmin@example.com / ${SEED_SUPERADMIN_PASSWORD === "admin123" ? "admin123" : "(环境变量设置)"}`);
  console.log(`  管理员: admin@example.com / ${SEED_ADMIN_PASSWORD === "admin123" ? "admin123" : "(环境变量设置)"}`);
  console.log(`  普通用户: user@example.com / ${SEED_USER_PASSWORD === "user123" ? "user123" : "(环境变量设置)"}`);
  console.log("=================================");
}

async function upsertUser(
  email: string,
  name: string,
  password: string,
  prems: string,
  description: string
) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    console.log(`  用户已存在: ${email}`);
    return existing;
  }
  const u = await prisma.user.create({
    data: {
      name,
      email,
      passwordHash: await bcrypt.hash(password, 10),
      prems,
      description,
    },
  });
  console.log(`  创建用户: ${email} (${prems})`);
  return u;
}

async function upsertOrgUser(orgId: string, name: string, userId: string | null, desc: string) {
  const existing = await prisma.orgMember.findFirst({ where: { orgId, name } });
  if (existing) return existing;
  const ou = await prisma.orgMember.create({
    data: { orgId, name, userId, description: desc },
  });
  console.log(`  创建组织成员: ${name}`);
  return ou;
}

async function upsertWorkTemplate(orgId: string, name: string, desc: string) {
  const existing = await prisma.workTemplate.findFirst({ where: { orgId, name } });
  if (existing) return existing;
  const wt = await prisma.workTemplate.create({
    data: { orgId, name, description: desc },
  });
  console.log(`  创建工作模板: ${name}`);
  return wt;
}

async function upsertPointTemplate(
  orgId: string,
  name: string,
  point: number,
  desc: string,
  workTemplateId: string
) {
  const existing = await prisma.pointTemplate.findFirst({ where: { orgId, name } });
  if (existing) return existing;
  const tpl = await prisma.pointTemplate.create({
    data: { orgId, name, point, description: desc, workTemplateId },
  });
  console.log(`  创建积分模板: ${name} (${point})`);
  return tpl;
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
