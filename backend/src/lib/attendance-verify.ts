import crypto from "crypto";
import { prisma } from "./prisma";
import { hasRole, ROLES } from "./auth";
import { canManageOrg } from "./org";
import { memberPermsAllow, parsePerms, ORG_PERM_KEYS } from "./permissions";
import { hit } from "./ratelimit";
import { sendMail } from "./mail";
import { BizError } from "./response";
import type { User } from "@prisma/client";

/**
 * 考勤打卡邮件验证码（与「修改邮箱验证码」同一套模式：Config 存码 + ratelimit 冷却/防爆破）：
 * - 打卡（本人单次 / 代打卡单次）提交时需携带 6 位邮件验证码
 * - 发送冷却 2 分钟（每 2 分钟至多 1 封），验证码 10 分钟有效，一次性消费
 * - 豁免：superadmin / 组织 owner / 持考勤管理、考勤审核或上班代打卡权限者
 *   （批量代打卡必持代打权限 → 天然豁免；普通成员需验证）
 */

const CODE_TTL_MS = 10 * 60_000;
/** 发送冷却：2 分钟 */
export const SEND_COOLDOWN_SEC = 120;
/** 验证尝试限流：10 分钟内至多 5 次 */
const VERIFY_ATTEMPTS = 5;
const VERIFY_WINDOW_MS = 10 * 60_000;

/** 打卡免验证权限键（组织级 ∪ 成员级） */
const EXEMPT_PERMS = ["org.attendance.manage", "org.attendance.review", "member.attendance.proxy"];

/**
 * 代打卡资格：superadmin / 组织 owner 越权；
 * 成员持 member.attendance.proxy（成员级）；
 * 或操作人组织用户档案持 org.attendance.manage / member.attendance.proxy（组织用户权限页可直接勾选上班代打卡）。
 */
export async function canProxyAttendance(user: User, orgId: string, memberPerms?: string | null): Promise<boolean> {
  if (await canManageOrg(user, orgId)) return true;
  if (memberPermsAllow(memberPerms, "member.attendance.proxy")) return true;
  const ou = await prisma.orgUser.findFirst({
    where: { orgId, userId: user.id, active: true },
    select: { permissions: true },
  });
  const keys = parsePerms(ou?.permissions);
  return keys.includes("org.attendance.manage") || keys.includes("member.attendance.proxy");
}

// 组织级键白名单（org.* 键对组织用户/成员都有效；member.* 键仅成员级生效）
const ORG_KEYS = new Set(ORG_PERM_KEYS);

const codeKey = (userId: string) => `attcode:${userId}`;

interface StoredCode {
  code: string;
  orgId: string;
  expiresAt: number;
}

/**
 * 当前用户在本组织打卡是否豁免邮件验证：
 * superadmin / owner 天然全有；活跃组织用户或成员持 EXEMPT_PERMS 任一权限即豁免。
 */
export async function attendanceCodeExempt(user: User, orgId: string): Promise<boolean> {
  if (hasRole(user.prems, ROLES.superadmin)) return true;
  if (await canManageOrg(user, orgId)) return true; // 组织 owner
  const [ou, om] = await Promise.all([
    prisma.orgUser.findFirst({ where: { orgId, userId: user.id, active: true }, select: { permissions: true } }),
    prisma.orgMember.findFirst({ where: { orgId, userId: user.id, active: true }, select: { permissions: true } }),
  ]);
  const keys = new Set<string>([...parsePerms(ou?.permissions), ...parsePerms(om?.permissions)]);
  return EXEMPT_PERMS.some((k) => keys.has(k) && (ORG_KEYS.has(k) || memberPermsAllow(om?.permissions, k)));
}

/**
 * 发送打卡验证码到操作人登录邮箱。
 * - 冷却 2 分钟（DB 限流，重启不丢失窗口）
 * - SMTP 未配置时 sendMail 自动进入开发模式（打印到控制台）
 */
export async function sendAttendanceCode(user: User, orgId: string): Promise<void> {
  if (!(await hit(`attcode-send:${user.id}`, 1, SEND_COOLDOWN_SEC * 1000))) {
    throw new BizError(`验证码发送冷却中，请 ${SEND_COOLDOWN_SEC} 秒后再试`, 429);
  }
  const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
  const payload: StoredCode = { code, orgId, expiresAt: Date.now() + CODE_TTL_MS };
  await prisma.config.upsert({
    where: { key: codeKey(user.id) },
    create: { key: codeKey(user.id), value: JSON.stringify(payload) },
    update: { value: JSON.stringify(payload) },
  });
  await sendMail(
    user.email,
    "考勤打卡验证码",
    `您的打卡验证码是 ${code}，${Math.round(CODE_TTL_MS / 60000)} 分钟内有效，仅限本人当次打卡使用。\n若非本人操作请忽略本邮件。`
  );
}

/** 校验验证码（不消费；打卡成功后由 consumeAttendanceCode 消费，失败打卡不浪费验证码） */
export async function verifyAttendanceCode(user: User, code: string): Promise<void> {
  // 爆破防护：尝试次数按用户限流
  if (!(await hit(`attcode-c:${user.id}`, VERIFY_ATTEMPTS, VERIFY_WINDOW_MS))) {
    throw new BizError("尝试过于频繁，请稍后再试", 429);
  }
  const row = await prisma.config.findUnique({ where: { key: codeKey(user.id) }, select: { value: true } });
  if (!row) throw new BizError("请先获取邮件验证码", 400);
  let data: StoredCode;
  try {
    data = JSON.parse(row.value) as StoredCode;
  } catch {
    throw new BizError("验证码错误或已过期", 400);
  }
  if (!data?.code || data.code !== code || Date.now() > data.expiresAt) {
    throw new BizError("验证码错误或已过期", 400);
  }
}

/** 打卡成功后消费验证码（一次性；幂等） */
export async function consumeAttendanceCode(userId: string): Promise<void> {
  await prisma.config.delete({ where: { key: codeKey(userId) } }).catch(() => {});
}

/** me 接口的验证信息（required = 当前用户在本组织打卡需要验证码） */
export async function attendanceVerifyInfo(user: User, orgId: string): Promise<{ required: boolean; cooldownSec: number }> {
  const required = !(await attendanceCodeExempt(user, orgId));
  return { required, cooldownSec: SEND_COOLDOWN_SEC };
}
