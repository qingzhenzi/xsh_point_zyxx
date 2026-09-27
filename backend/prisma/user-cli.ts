/**
 * 系统用户管理 CLI（容器内唯一合法的账户管理通道之一）。
 *
 * 背景：API 层（/api/user/manage）已禁止创建/修改/删除超级管理员，
 * 超管账号只能通过本 CLI 或直接操作数据库建立。本 CLI 同时提供日常
 * 账户管理（创建/改角色/重置密码/启停/删除），并写入审计日志（操作人记为 cli）。
 *
 * 用法（项目内）：
 *   npm run cli:user -- list
 * 容器内：
 *   docker exec -it <backend容器> npx tsx prisma/user-cli.ts list
 *
 * 命令：
 *   list [--q 关键词]                                    用户列表（姓名/邮箱/手机模糊）
 *   info --email <邮箱>                                   查看用户详情
 *   create --email <邮箱> --name <姓名> --password <密码> [--role user|admin|superadmin]
 *          [--phone <手机>] [--description <描述>] [--inactive]        创建用户（默认 user 角色、启用）
 *   set-role --email <邮箱> --role <user|admin|superadmin>              修改角色（变更后旧会话吊销）
 *   reset-password --email <邮箱> [--password <新密码>]                 重置密码（缺省随机生成并打印；旧会话吊销）
 *   set --email <邮箱> [--name <姓名>] [--phone <手机>] [--description <描述>] [--active true|false]
 *          修改资料字段（不会改动角色/密码）
 *   enable --email <邮箱> | disable --email <邮箱>                      启用/停用（停用吊销旧会话）
 *   delete --email <邮箱> [--force]                                     删除用户（超管需 --force；组织负责人不可删）
 *
 * 说明：
 * - .env 存在时自动加载（不覆盖已有环境变量），DATABASE_URL 指向目标库；
 * - 所有变更写入 AuditLog（operatorType=system, operatorName=cli），可在系统审计中追溯；
 * - 删除为物理删除，不可恢复；被组织绑定的账号请先解绑/转移。
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

// ---- 加载 .env（不覆盖已有环境变量） ----
(function loadEnv() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith("#")) continue;
    const key = m[1];
    let val = m[2];
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!(key in process.env)) process.env[key] = val;
  }
})();

const prisma = new PrismaClient();
const ROLES = ["user", "admin", "superadmin"] as const;
type Role = (typeof ROLES)[number];
const ROLE_TEXT: Record<Role, string> = { superadmin: "超级管理员", admin: "管理员", user: "普通用户" };

// ---- 参数解析：--key value / --flag ----
function parseArgs(argv: string[]) {
  const opts: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        opts[key] = next;
        i++;
      } else opts[key] = true;
    }
  }
  return opts;
}

function str(v: string | boolean | undefined): string {
  return typeof v === "string" ? v : "";
}
function die(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

/** 可读随机密码（去掉易混淆字符） */
function randomPassword(len = 12): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789!@#$%";
  const bytes = crypto.randomBytes(len);
  return [...bytes].map((b) => chars[b % chars.length]).join("");
}

/** 按邮箱查用户（大小写不敏感；CLI 全程以邮箱定位） */
async function findByEmail(email: string) {
  if (!email) die("缺少 --email 参数");
  const u = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } });
  if (!u) die(`用户不存在：${email}`);
  return u;
}

async function audit(action: string, target: { id: string; name: string }, detail: Record<string, unknown>) {
  await prisma.auditLog.create({
    data: {
      scope: "user",
      action,
      targetType: "用户",
      targetId: target.id,
      targetLabel: target.name,
      operatorType: "system",
      operatorName: "cli",
      detail: detail as object,
    },
  });
}

/** 会话吊销：改密/改角色/停用后 +1，旧 JWT 全部失效 */
async function revokeSessions(id: string) {
  await prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
}

function printUser(u: {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  prems: string;
  active: boolean;
  description: string | null;
  createdAt: Date;
}) {
  console.log(
    [
      `  姓名: ${u.name}`,
      `  邮箱: ${u.email}`,
      `  角色: ${ROLE_TEXT[u.prems as Role] ?? u.prems}`,
      `  状态: ${u.active ? "启用" : "停用"}`,
      u.phone ? `  手机: ${u.phone}` : null,
      u.description ? `  描述: ${u.description}` : null,
      `  ID:   ${u.id}`,
      `  创建: ${u.createdAt.toLocaleString()}`,
    ]
      .filter(Boolean)
      .join("\n")
  );
}

// ---- 子命令实现 ----
async function cmdList(opts: Record<string, string | boolean>) {
  const q = str(opts.q);
  const role = str(opts.role) as Role;
  if (opts.role !== undefined && !ROLES.includes(role)) die(`--role 仅支持 ${ROLES.join("/")}`);
  const where = {
    ...(role ? { prems: role } : {}),
    ...(q
      ? { OR: [{ name: { contains: q, mode: "insensitive" as const } }, { email: { contains: q, mode: "insensitive" as const } }, { phone: { contains: q } }] }
      : {}),
  };
  const users = await prisma.user.findMany({ where, orderBy: { createdAt: "desc" }, take: 100 });
  if (!users.length) return console.log("（无匹配用户）");
  for (const u of users) {
    console.log(
      `${u.active ? "●" : "○"} ${u.email.padEnd(30)} ${ROLE_TEXT[u.prems as Role] ?? u.prems}  ${u.name}${u.active ? "" : "（停用）"}`
    );
  }
  console.log(`共 ${users.length} 个账户（● 启用 / ○ 停用）`);
}

async function cmdInfo(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  printUser(u);
}

async function cmdCreate(opts: Record<string, string | boolean>) {
  const email = str(opts.email).trim().toLowerCase();
  const name = str(opts.name).trim();
  const password = str(opts.password);
  const role = (str(opts.role) || "user") as Role;
  if (!email || !email.includes("@")) die("缺少合法 --email");
  if (!name) die("缺少 --name");
  if (password.length < 8) die("密码至少 8 位（--password）");
  if (!ROLES.includes(role)) die(`--role 仅支持 ${ROLES.join("/")}`);

  const exists = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
  if (exists) die(`该邮箱已被注册：${email}`);

  const user = await prisma.user.create({
    data: {
      email,
      name,
      passwordHash: await bcrypt.hash(password, 10),
      prems: role,
      phone: str(opts.phone).trim() || null,
      description: str(opts.description).trim() || null,
      active: !opts.inactive,
    },
  });
  await audit("create", user, { email, prems: role, via: "cli" });
  console.log(`✓ 已创建${role === "superadmin" ? "超级管理员" : ROLE_TEXT[role]}：${email}`);
  printUser(user);
  if (role === "superadmin") console.warn("⚠ 已创建超级管理员账户 —— 请妥善保管凭据；该操作已写入系统审计。");
}

async function cmdSetRole(opts: Record<string, string | boolean>) {
  const role = str(opts.role) as Role;
  if (!ROLES.includes(role)) die(`--role 仅支持 ${ROLES.join("/")}`);
  const u = await findByEmail(str(opts.email));
  if (u.prems === role) return console.log(`角色未变化（${ROLE_TEXT[role]}）`);
  await prisma.user.update({ where: { id: u.id }, data: { prems: role } });
  await revokeSessions(u.id);
  await audit("update", u, { prems: role, from: u.prems, via: "cli" });
  console.log(`✓ ${u.email}：${ROLE_TEXT[u.prems as Role] ?? u.prems} → ${ROLE_TEXT[role]}（旧会话已全部吊销）`);
  if (role === "superadmin") console.warn("⚠ 已授予超级管理员角色 —— 该操作已写入系统审计。");
}

/** 设为超管（语义化快捷命令：= set-role superadmin） */
async function cmdGrantSuperadmin(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  if (u.prems === "superadmin") return console.log(`${u.email} 已是超级管理员`);
  await prisma.user.update({ where: { id: u.id }, data: { prems: "superadmin" } });
  await revokeSessions(u.id);
  await audit("update", u, { prems: "superadmin", from: u.prems, via: "cli" });
  console.log(`✓ ${u.email} 已设为超级管理员（旧会话已全部吊销）`);
  console.warn("⚠ 已授予超级管理员角色 —— 该操作已写入系统审计。");
}

/** 撤销超管（降为 user 或 --to admin） */
async function cmdRevokeSuperadmin(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  if (u.prems !== "superadmin") return console.log(`${u.email} 不是超级管理员（当前：${ROLE_TEXT[u.prems as Role] ?? u.prems}）`);
  const to = (str(opts.to) || "user") as Role;
  if (!ROLES.includes(to) || to === "superadmin") die("--to 仅支持 user/admin");
  await prisma.user.update({ where: { id: u.id }, data: { prems: to } });
  await revokeSessions(u.id);
  await audit("update", u, { prems: to, from: "superadmin", via: "cli" });
  console.log(`✓ ${u.email} 已撤销超级管理员 → ${ROLE_TEXT[to]}（旧会话已全部吊销）`);
}

async function cmdResetPassword(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  const password = str(opts.password) || randomPassword();
  if (password.length < 8) die("新密码至少 8 位（--password）");
  await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await bcrypt.hash(password, 10) } });
  await revokeSessions(u.id);
  await audit("password-reset", u, { via: "cli" });
  console.log(`✓ ${u.email} 密码已重置（旧会话已全部吊销）：`);
  if (!opts.password) console.log(`  新密码：${password}\n  （仅显示一次，请立即转交并提醒首登修改）`);
}

async function cmdSet(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  const data: Record<string, unknown> = {};
  if (opts.name !== undefined) data.name = str(opts.name).trim();
  if (opts.phone !== undefined) data.phone = str(opts.phone).trim() || null;
  if (opts.description !== undefined) data.description = str(opts.description).trim() || null;
  if (opts.active !== undefined) data.active = str(opts.active) === "true";
  if (!Object.keys(data).length) die("没有可更新字段（--name/--phone/--description/--active）");
  const user = await prisma.user.update({ where: { id: u.id }, data });
  await audit("update", u, { ...data, via: "cli" });
  console.log(`✓ 已更新 ${u.email}`);
  printUser(user);
}

async function cmdEnableDisable(opts: Record<string, string | boolean>, enable: boolean) {
  const u = await findByEmail(str(opts.email));
  if (u.active === enable) return console.log(`账户已是${enable ? "启用" : "停用"}状态`);
  await prisma.user.update({ where: { id: u.id }, data: { active: enable } });
  if (!enable) await revokeSessions(u.id);
  await audit("update", u, { active: enable, via: "cli" });
  console.log(`✓ ${u.email} 已${enable ? "启用" : "停用"}${enable ? "" : "（旧会话已全部吊销）"}`);
}

async function cmdDelete(opts: Record<string, string | boolean>) {
  const u = await findByEmail(str(opts.email));
  if (u.prems === "superadmin" && !opts.force)
    die("该账户是超级管理员：删除需追加 --force（超管为系统级主体，请确认确有必要）");
  const owned = await prisma.org.count({ where: { ownerUserId: u.id } });
  if (owned > 0) die(`该用户是 ${owned} 个组织的负责人，请先转移组织后再删除`);
  await prisma.user.delete({ where: { id: u.id } });
  await audit("delete", u, { email: u.email, prems: u.prems, via: "cli" });
  console.log(`✓ 已删除 ${u.email}（不可恢复；审计已记录）`);
}

// ---- 入口 ----
async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const opts = parseArgs(rest);
  switch (cmd) {
    case "list":
      return cmdList(opts);
    case "info":
      return cmdInfo(opts);
    case "create":
      return cmdCreate(opts);
    case "set-role":
      return cmdSetRole(opts);
    case "grant-superadmin":
      return cmdGrantSuperadmin(opts);
    case "revoke-superadmin":
      return cmdRevokeSuperadmin(opts);
    case "reset-password":
      return cmdResetPassword(opts);
    case "set":
      return cmdSet(opts);
    case "enable":
      return cmdEnableDisable(opts, true);
    case "disable":
      return cmdEnableDisable(opts, false);
    case "delete":
      return cmdDelete(opts);
    default:
      console.log(
        [
          "系统用户管理 CLI",
          "",
          "用法：npx tsx prisma/user-cli.ts <命令> [参数]",
          "",
          "  list            列出用户（--q 关键词；--role user|admin|superadmin 按角色筛选）",
          "  info            查看用户（--email）",
          "  create          创建用户（--email --name --password [--role user|admin|superadmin] [--phone] [--description] [--inactive]）",
          "  set-role        修改角色（--email --role user|admin|superadmin）",
          "  grant-superadmin     设置超管（--email）",
          "  revoke-superadmin    撤销超管（--email [--to user|admin]，默认降为 user；可撤销全部超管，需要时再 grant 回来）",
          "  reset-password  重置密码（--email [--password]；缺省随机生成）",
          "  set             修改资料（--email [--name] [--phone] [--description] [--active true|false]）",
          "  enable/disable  启用/停用（--email）",
          "  delete          删除用户（--email [--force]；超管需 --force）",
          "",
          "所有变更写入审计日志（操作人 cli）；改密/改角色/停用会吊销该账户全部旧会话。",
        ].join("\n")
      );
  }
}

main()
  .catch((e) => {
    console.error("✗ 执行失败：", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
