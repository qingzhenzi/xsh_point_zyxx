/* 用户管理 e2e：筛选参数 + 创建 + 清理 */
import { prisma } from "./src/lib/prisma";
import { hashPassword } from "./src/lib/password";

async function main() {
  const email = "e2e-usermgr@test.local";
  await prisma.user.deleteMany({ where: { email } });

  // 模拟 GET /user/manage?prems=admin&active=1 的筛选语义
  const where: any = { prems: "admin", active: true };
  const admins = await prisma.user.count({ where });
  console.log("[1] 角色+状态筛选（admin+启用）:", admins, "人");

  // 创建（POST 语义：user 角色）
  const u = await prisma.user.create({ data: { name: "E2E用户", email, passwordHash: await hashPassword("test-pass-123"), prems: "user", active: true } });
  console.log("[2] 创建:", u.email, u.prems);

  // 关键词 + 筛选组合
  const found = await prisma.user.count({ where: { AND: [{ OR: [{ name: { contains: "E2E" } }] }, { prems: "user" }] } });
  console.log("[3] 关键词+角色组合:", found === 1 ? "OK" : "FAIL");

  await prisma.user.delete({ where: { id: u.id } });
  console.log("[4] 清理 OK");
}
main().catch((e) => { console.error("FAIL:", e); process.exit(1); }).finally(() => prisma.$disconnect());
