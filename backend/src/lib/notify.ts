import { prisma } from "@/lib/prisma";
import { getSettingsMap } from "@/lib/settings";
import type { Prisma, PrismaClient } from "@prisma/client";

/** 可写 mailJob 的客户端（事务内传 tx，与业务数据同事务；事务外传 prisma） */
type MailClient = Prisma.TransactionClient | PrismaClient;

/**
 * 通知服务：所有通知类邮件一律入 MailJob 队列，由调度器批量投递。
 * 入队前检查：目标用户启用 + 对应类别订阅开启 + 免打扰时段（推迟到时段结束）。
 */

export type NotifyKind = "point" | "schedule" | "review" | "notice" | "test";

/** 队列参数（系统设置，DB 优先、env 兜底、带默认值） */
export async function getNotifyConfig() {
  const s = await getSettingsMap();
  const num = (v: string | undefined, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : dflt;
  };
  return {
    enabled: s.notify_enabled !== "0",
    batchSize: Math.min(500, Math.max(1, num(s.notify_batch_size, 10))),
    intervalSec: Math.min(3600, Math.max(10, num(s.notify_interval_sec, 60))),
    retryMax: Math.min(10, Math.max(0, num(s.notify_retry_max, 3))),
    backoffSec: Math.min(86400, Math.max(10, num(s.notify_retry_backoff_sec, 300))),
    sentKeepDays: Math.min(365, Math.max(1, num(s.notify_sent_keep_days, 30))),
  };
}

/** 订阅类别 → NotifyPref 字段 */
const KIND_FIELD: Record<NotifyKind, "pointChange" | "schedule" | "reviewPending" | "reviewResult" | "notice" | "test"> = {
  point: "pointChange",
  schedule: "schedule",
  review: "reviewPending", // 由调用方区分 reviewPending/reviewResult
  notice: "notice",
  test: "notice",
};

function inQuietWindow(now: Date, start: string | null, end: string | null): boolean {
  if (!start || !end || !/^\d{1,2}:\d{2}$/.test(start) || !/^\d{1,2}:\d{2}$/.test(end)) return false;
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  const cur = now.getHours() * 60 + now.getMinutes();
  const sMin = sh * 60 + sm;
  const eMin = eh * 60 + em;
  return sMin <= eMin ? cur >= sMin && cur < eMin : cur >= sMin || cur < eMin;
}

/** 免打扰期内返回时段结束时刻；否则返回 base */
function quietAdjustedNext(pref: { quietStart: string | null; quietEnd: string | null }, base: Date): Date {
  if (!inQuietWindow(base, pref.quietStart, pref.quietEnd)) return base;
  const [eh, em] = (pref.quietEnd ?? "00:00").split(":").map(Number);
  const end = new Date(base.getFullYear(), base.getMonth(), base.getDate(), eh, em, 0, 0);
  return end.getTime() <= base.getTime() ? new Date(end.getTime() + 24 * 3600 * 1000) : end;
}

export interface NotifyInput {
  kind: NotifyKind;
  /** 值对象：kind=review 时用 subtype 区分 pending/result */
  subtype?: "pending" | "result";
  /** 覆盖订阅字段（缺省按 kind/subtype 推导；如被代打提醒用 clockProxy） */
  prefField?: "pointChange" | "schedule" | "reviewPending" | "reviewResult" | "notice" | "clockProxy";
  userIds: string[];
  subject: string;
  text: string;
  html?: string;
  orgId?: string | null;
}

/**
 * 入队通知。逐个用户检查订阅开关与免打扰；忽略停用用户。
 * 返回 { queued, skipped }。
 */
export async function enqueueNotify(input: NotifyInput): Promise<{ queued: number; skipped: number }> {
  const ids = [...new Set(input.userIds.filter(Boolean))];
  if (!ids.length) return { queued: 0, skipped: 0 };

  const users = await prisma.user.findMany({
    where: { id: { in: ids }, active: true },
    select: { id: true, email: true },
  });
  const userMap = new Map(users.map((u) => [u.id, u.email]));
  let queued = 0;
  let skipped = 0;

  for (const uid of ids) {
    const to = userMap.get(uid);
    if (!to) {
      skipped++;
      continue;
    }
    const pref = await ensurePref(uid);
    const field = input.prefField ?? (input.kind === "review" ? (input.subtype === "result" ? "reviewResult" : "reviewPending") : KIND_FIELD[input.kind]);
    if (pref[field as keyof typeof pref] === "0") {
      skipped++;
      continue;
    }
    await prisma.mailJob.create({
      data: {
        to,
        subject: input.subject,
        text: input.text,
        html: input.html ?? null,
        kind: input.kind,
        orgId: input.orgId ?? null,
        userId: uid,
        nextAttemptAt: quietAdjustedNext(pref, new Date()),
      },
    });
    queued++;
  }
  return { queued, skipped };
}

/** 读取（或创建默认）用户订阅配置 */
export async function ensurePref(userId: string) {
  const found = await prisma.notifyPref.findUnique({ where: { userId } });
  if (found) return found;
  return prisma.notifyPref.create({ data: { userId } });
}

function mailHtml(title: string, body: string): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:520px;margin:0 auto;padding:24px;">
<h2 style="font-size:17px;color:#1f2329;margin:0 0 12px;">${title}</h2>
<div style="font-size:14px;color:#333;line-height:1.8;white-space:pre-line;">${body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</div>
<hr style="border:none;border-top:1px solid #eee;margin:20px 0 10px;" />
<p style="font-size:11px;color:#999;">此邮件由积分管理系统发送，可在「个人中心 → 通知订阅」中调整或关闭。</p>
</div>`;
}

/** 组织内拥有指定权限键的用户（含组织 owner；permissions 为 JSON 数组字符串） */
export async function orgUserIdsWithPerm(orgId: string, permKey: string): Promise<string[]> {
  const [ous, org] = await Promise.all([
    prisma.orgUser.findMany({ where: { orgId, active: true }, select: { userId: true, permissions: true } }),
    prisma.org.findUnique({ where: { id: orgId }, select: { ownerUserId: true } }),
  ]);
  const ids = new Set<string>();
  for (const ou of ous) {
    try {
      const perms = ou.permissions ? (JSON.parse(ou.permissions) as string[]) : [];
      if (perms.includes(permKey)) ids.add(ou.userId);
    } catch {
      /* 权限串损坏则忽略 */
    }
  }
  if (org?.ownerUserId) ids.add(org.ownerUserId);
  return [...ids];
}

/* ---------------- 业务事件模板 ---------------- */

/** 邮件里的本地日期（YYYY-MM-DD；避免 UTC 偏移一天） */
function mailDate(d?: Date | string | null): string | null {
  if (!d) return null;
  const x = new Date(d);
  if (isNaN(x.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/** 邮件尾部统一说明 */
const MAIL_FOOTER = "此邮件由积分管理系统发送，可在「个人中心 → 通知订阅」中调整或关闭。";

/** 积分变动邮件文案（队列版/事务版共用；完整展示分值、余额、发生日期、模板、时段、备注、操作人） */
function pointMailContent(evt: {
  point: number;
  note: string | null;
  templateName?: string | null;
  slotName?: string | null;
  logDate?: Date | string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  operatorName?: string | null;
  memberName: string;
}) {
  const signed = `${evt.point > 0 ? "+" : ""}${evt.point}`;
  const subject = `【积分变动】${signed} 分`;
  const lines: string[] = [`${evt.memberName} 您好：`, `您的积分发生变动：${signed} 分`];
  if (evt.balanceBefore != null) lines.push(`变动前余额：${evt.balanceBefore} 分`);
  if (evt.balanceAfter != null) lines.push(`变动后余额：${evt.balanceAfter} 分`);
  const ld = mailDate(evt.logDate);
  if (ld) lines.push(`发生日期：${ld}`);
  if (evt.templateName) lines.push(`积分模板：${evt.templateName}`);
  if (evt.slotName) lines.push(`时段：${evt.slotName}`);
  if (evt.note) lines.push(`备注：${evt.note}`);
  if (evt.operatorName) lines.push(`操作人：${evt.operatorName}`);
  lines.push("", MAIL_FOOTER);
  const text = lines.join("\n");
  return { subject, text, html: mailHtml(subject, text) };
}

/** 事务内入队积分变动通知：mailJob 与积分流水同事务写入，保证一致（通知异常不阻断主流程） */
export async function notifyPointLogTx(
  client: MailClient,
  evt: { orgId: string; orgMemberId: string; point: number; note: string | null; templateName?: string | null; slotName?: string | null; logDate?: Date | string | null; balanceBefore?: number | null; balanceAfter?: number | null; operatorName?: string | null }
): Promise<void> {
  try {
    const member = await client.orgMember.findUnique({
      where: { id: evt.orgMemberId },
      select: { userId: true, name: true },
    });
    if (!member?.userId) return;
    const [u, pref] = await Promise.all([
      prisma.user.findUnique({ where: { id: member.userId }, select: { email: true, active: true } }),
      ensurePref(member.userId),
    ]);
    if (!u?.active || pref.pointChange === "0") return;
    const { subject, text, html } = pointMailContent({ ...evt, memberName: member.name });
    await client.mailJob.create({
      data: {
        to: u.email,
        subject,
        text,
        html,
        kind: "point",
        orgId: evt.orgId,
        userId: member.userId,
        nextAttemptAt: quietAdjustedNext(pref, new Date()),
      },
    });
  } catch (err) {
    console.error("[notify] 积分变动通知入队失败（不阻断主流程）:", err);
  }
}

/** 积分变动 → 被操作成员绑定的账号（事务外） */
export async function notifyPointLog(evt: { orgMemberId: string; orgId: string; point: number; note: string | null; templateName?: string | null; slotName?: string | null; logDate?: Date | string | null; balanceBefore?: number | null; balanceAfter?: number | null; operatorName?: string | null }) {
  const member = await prisma.orgMember.findUnique({
    where: { id: evt.orgMemberId },
    select: { userId: true, name: true },
  });
  if (!member?.userId) return { queued: 0, skipped: 0 };
  const { subject, text, html } = pointMailContent({ ...evt, memberName: member.name });
  return enqueueNotify({ kind: "point", userIds: [member.userId], subject, text, html, orgId: evt.orgId });
}

/** 积分流水归档/恢复/修正 → 余额重算通知成员账号（kind=point；完整留痕信息） */
export async function notifyPointLogAdjusted(evt: {
  orgId: string;
  orgMemberId: string;
  point: number;
  archived: boolean;
  /** 原地修正（激活→激活） */
  isCorrection?: boolean;
  archiveReason?: string | null;
  restoreReason?: string | null;
  correctionReason?: string | null;
  /** 修正时的字段变更明细（分值/模板/时段/日期/备注） */
  changes?: string[];
  templateName?: string | null;
  slotName?: string | null;
  note?: string | null;
  logDate?: Date | string | null;
  balanceBefore?: number | null;
  balanceAfter: number;
  operatorName: string;
}) {
  const member = await prisma.orgMember.findUnique({
    where: { id: evt.orgMemberId },
    select: { userId: true, name: true },
  });
  if (!member?.userId) return { queued: 0, skipped: 0 };
  const action = evt.isCorrection ? "修正" : evt.archived ? "归档" : "恢复";
  const signed = `${evt.point > 0 ? "+" : ""}${evt.point}`;
  const subject = `【积分变动】流水被${action}，余额调整为 ${evt.balanceAfter} 分`;
  const lines: string[] = [
    `${member.name} 您好：`,
    `您的一笔积分流水（${signed} 分）已被管理员${action}${evt.archived ? "（不再计入余额）" : evt.isCorrection ? "（已原地更正）" : "（重新计入余额）"}。`,
  ];
  const reason = evt.archived ? evt.archiveReason : evt.isCorrection ? evt.correctionReason : evt.restoreReason;
  if (reason) lines.push(`原因：${reason}`);
  if (evt.isCorrection && evt.changes?.length) lines.push(`更正明细：${evt.changes.join("；")}`);
  if (evt.balanceBefore != null) lines.push(`变动前余额：${evt.balanceBefore} 分`);
  lines.push(`变动后余额：${evt.balanceAfter} 分`);
  const ld = mailDate(evt.logDate);
  if (ld) lines.push(`发生日期：${ld}`);
  if (evt.templateName) lines.push(`积分模板：${evt.templateName}`);
  if (evt.slotName) lines.push(`时段：${evt.slotName}`);
  if (evt.note) lines.push(`备注：${evt.note}`);
  lines.push(`操作人：${evt.operatorName}`, "", MAIL_FOOTER);
  const text = lines.join("\n");
  return enqueueNotify({ kind: "point", userIds: [member.userId], subject, text, html: mailHtml(subject, text), orgId: evt.orgId });
}

/** 新日程指派 → 被指派成员绑定的账号 */
export async function notifySchedulesAssigned(items: { orgMemberId: string; orgId: string }[], title: string, when: string, operatorName: string) {
  return notifyScheduleLifecycle("assigned", items, title, when, operatorName, undefined);
}

/** 日程生命周期通知（指派/更新/取消/恢复），kind=schedule，不发送给未绑定账号的成员 */
export async function notifyScheduleLifecycle(
  action: "assigned" | "updated" | "cancelled" | "restored",
  items: { orgMemberId: string; orgId: string }[],
  title: string,
  when: string,
  operatorName: string,
  extra?: string | null
) {
  const ids = items.map((i) => i.orgMemberId);
  if (!ids.length) return { queued: 0, skipped: 0 };
  const members = await prisma.orgMember.findMany({ where: { id: { in: ids }, userId: { not: null } }, select: { userId: true } });
  const userIds = members.map((m) => m.userId!).filter(Boolean);
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const head = { assigned: `【日程安排】${title}`, updated: `【日程更新】${title}`, cancelled: `【日程取消】${title}`, restored: `【日程恢复】${title}` }[action];
  const body = {
    assigned: `您有一个新的日程安排：\n「${title}」\n时间：${when}\n请按时完成并及时在日程页提交。`,
    updated: `您的日程已更新：\n「${title}」\n时间：${when}\n请以最新内容为准。`,
    cancelled: `您的日程已取消：\n「${title}」\n原时间：${when}${extra ? `\n原因：${extra}` : ""}`,
    restored: `您的日程已恢复：\n「${title}」\n时间：${when}`,
  }[action];
  const subject = head;
  const text = `${body}\n操作人：${operatorName}`;
  return enqueueNotify({ kind: "schedule", userIds, subject, text, html: mailHtml(subject, text), orgId: items[0]?.orgId });
}

/** 直审标记（管理员直接标记日程完成/失败）→ 日程目标成员绑定的账号（kind=review，受 reviewResult 订阅控制） */
export async function notifyScheduleMarked(userId: string | null, scheduleTitle: string, status: "done" | "failed", point: number | null, operatorName: string) {
  if (!userId) return { queued: 0, skipped: 0 };
  const subject = `【审核结果】日程「${scheduleTitle}」已被管理员标记为${status === "done" ? "完成" : "失败"}`;
  const pointLine = point == null ? "" : `相应积分（${point > 0 ? "+" : ""}${point} 分）已发放到您的账户。\n`;
  const text = `您的日程「${scheduleTitle}」已被管理员直接标记为${status === "done" ? "已完成" : "失败"}。\n${pointLine}如有异议请联系组织管理员。\n操作人：${operatorName}`;
  return enqueueNotify({ kind: "review", subtype: "result", userIds: [userId], subject, text, html: mailHtml(subject, text) });
}

/** 组织成员绑定/解绑系统账号 → 被绑定用户（kind=notice） */
export async function notifyOrgMemberBound(userIds: string[], orgName: string, bound: boolean, operatorName: string) {
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const subject = bound ? `【组织通知】您已成为组织「${orgName}」的组织用户` : `【组织通知】您在组织「${orgName}」的组织用户身份已移除`;
  const text = bound
    ? `您已被添加为组织「${orgName}」的组织用户，可登录系统查看该组织的管理视图（权限由组织 owner 配置）。\n操作人：${operatorName}`
    : `您在组织「${orgName}」的组织用户身份已被移除，如非本人操作请联系组织负责人。\n操作人：${operatorName}`;
  return enqueueNotify({ kind: "notice", userIds, subject, text, html: mailHtml(subject, text) });
}

/** 组织归档/恢复 → 组织 owner（kind=notice） */
export async function notifyOrgArchived(ownerUserId: string | null, orgName: string, archived: boolean, archiveReason: string | null, operatorName: string) {
  if (!ownerUserId) return { queued: 0, skipped: 0 };
  const subject = archived ? `【组织通知】组织「${orgName}」已被归档` : `【组织通知】组织「${orgName}」已恢复启用`;
  const text = archived
    ? `组织「${orgName}」已被超级管理员归档，组织内所有写操作暂停（数据保留，可恢复）。${archiveReason ? `\n原因：${archiveReason}` : ""}\n如需恢复请联系平台管理员。\n操作人：${operatorName}`
    : `组织「${orgName}」已由超级管理员恢复启用，组织功能已全部恢复。\n操作人：${operatorName}`;
  return enqueueNotify({ kind: "notice", userIds: [ownerUserId], subject, text, html: mailHtml(subject, text) });
}

/** 待审核申请 → 组织内有日程审核权限的管理者 */
export async function notifyReviewRequest(orgId: string, applicantName: string, scheduleTitle: string, targetType: "done" | "failed", operatorName: string) {
  const userIds = await orgUserIdsWithPerm(orgId, "org.schedule.review");
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const subject = `【审核请求】${applicantName} 提交了日程${targetType === "done" ? "完成" : "失败"}申请`;
  const text = `日程「${scheduleTitle}」收到一条${targetType === "done" ? "完成" : "失败"}申请：\n申请人：${applicantName}\n请前往管理端「审核」页处理。\n（提交人：${operatorName}）`;
  return enqueueNotify({ kind: "review", subtype: "pending", userIds, subject, text, html: mailHtml(subject, text), orgId });
}

/** 审核结论 → 申请人绑定的账号 */
export async function notifyReviewResult(userId: string | null, scheduleTitle: string, approved: boolean, operatorName: string) {
  if (!userId) return { queued: 0, skipped: 0 };
  const subject = `【审核结果】日程「${scheduleTitle}」申请已${approved ? "通过" : "驳回"}`;
  const text = `您提交的日程申请「${scheduleTitle}」已被${approved ? "审核通过" : "驳回"}。\n${approved ? "相应积分将发放到您的账户。" : "如有异议请联系组织管理员，或重新提交申请。"}\n审核人：${operatorName}`;
  return enqueueNotify({ kind: "review", subtype: "result", userIds: [userId], subject, text, html: mailHtml(subject, text) });
}

/** 积分申请提交通知 → 有审核权限的绑定账号 */
export async function notifyPointRequest(orgId: string, targetMemberName: string, templateName: string | null, point: number, content: string | null, submitterName?: string) {
  const userIds = await orgUserIdsWithPerm(orgId, "org.point.review");
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const subject = `【积分申请】${targetMemberName} 申请 ${point > 0 ? "+" : ""}${point} 分`;
  const text = `收到一条积分申请：\n积分对象：${targetMemberName}\n${templateName ? `参考模板：${templateName}\n` : ""}申请分值：${point} 分\n事由：${content || "（未填写）"}\n请前往移动端「积分审核」处理。${submitterName ? `\n提交人：${submitterName}` : ""}`;
  return enqueueNotify({ kind: "review", subtype: "pending", userIds, subject, text, html: mailHtml(subject, text), orgId });
}

/** 积分申请审核结果 → 积分对象绑定账号 + 提交人 */
export async function notifyPointRequestResult(
  userIds: (string | null | undefined)[],
  approved: boolean,
  point: number,
  templateName: string | null,
  content: string | null,
  reviewContent: string | null,
  operatorName: string
) {
  const ids = [...new Set(userIds.filter((v): v is string => !!v))];
  if (!ids.length) return { queued: 0, skipped: 0 };
  const title = templateName ? `「${templateName}」` : "积分";
  const subject = `【积分申请】${title}申请已${approved ? "通过" : "驳回"}`;
  const text = `积分申请（${point} 分${templateName ? `，模板「${templateName}」` : ""}）已被${approved ? "审核通过" : "驳回"}。\n${approved ? `实际发放：${point} 分，已计入积分。` : "如有异议请联系组织管理员，或调整后重新提交。"}${reviewContent ? `\n审核意见：${reviewContent}` : ""}\n审核人：${operatorName}`;
  return enqueueNotify({ kind: "review", subtype: "result", userIds: ids, subject, text, html: mailHtml(subject, text) });
}

/** 系统公告（orgId 空 = 全体用户） / 组织公告（orgId 有值 = 该组织用户） */
export async function notifyAlert(orgId: string | null, content: string, publisherName: string) {
  let userIds: string[];
  if (orgId) {
    const ous = await prisma.orgUser.findMany({ where: { orgId, active: true }, select: { userId: true } });
    userIds = ous.map((o) => o.userId);
  } else {
    const us = await prisma.user.findMany({ where: { active: true }, select: { id: true } });
    userIds = us.map((u) => u.id);
  }
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const subject = `【${orgId ? "组织公告" : "系统公告"}】新公告发布`;
  const text = `${content}\n\n发布人：${publisherName}`;
  return enqueueNotify({ kind: "notice", userIds, subject, text, html: mailHtml(subject, text), orgId });
}

/* ---------------- 考勤（打卡/审核）通知 ---------------- */

/** 组织内持有指定权限键的启用成员绑定的用户 id（成员级权限，如 org.attendance.review） */
async function orgMemberUserIdsWithPerm(orgId: string, permKey: string): Promise<string[]> {
  const members = await prisma.orgMember.findMany({
    where: { orgId, active: true, userId: { not: null } },
    select: { userId: true, permissions: true },
  });
  const ids = new Set<string>();
  for (const m of members) {
    try {
      const perms = m.permissions ? (JSON.parse(m.permissions) as string[]) : [];
      if (perms.includes(permKey) && m.userId) ids.add(m.userId);
    } catch {
      /* 权限串损坏则忽略 */
    }
  }
  return [...ids];
}

/** 考勤审核人用户集合：日程审核 ∪ 考勤审核（组织用户 + 成员级权限）+ 组织 owner */
export async function attendanceReviewerUserIds(orgId: string): Promise<string[]> {
  const [scheduleOrg, attendOrg, scheduleMem, attendMem] = await Promise.all([
    orgUserIdsWithPerm(orgId, "org.schedule.review"),
    orgUserIdsWithPerm(orgId, "org.attendance.review"),
    orgMemberUserIdsWithPerm(orgId, "org.schedule.review"),
    orgMemberUserIdsWithPerm(orgId, "org.attendance.review"),
  ]);
  return [...new Set([...scheduleOrg, ...attendOrg, ...scheduleMem, ...attendMem])];
}

/** 打卡提交通知 → 有日程/考勤审核权限的管理者 */
export async function notifyAttendanceClock(
  orgId: string,
  evt: {
    memberName: string;
    action: "in" | "out";
    date: string;
    slotName: string | null;
    proxy: boolean;
    operatorName: string;
    retro: boolean;
  }
) {
  const userIds = await attendanceReviewerUserIds(orgId);
  if (!userIds.length) return { queued: 0, skipped: 0 };
  const act = evt.action === "in" ? "上班" : "下班";
  const src = evt.proxy ? `代打卡（操作人：${evt.operatorName}）` : "本人打卡";
  const subject = `【考勤打卡】${evt.memberName} ${evt.date} ${act}打卡`;
  const text = `收到一条${evt.retro ? "补登" : ""}打卡记录：\n成员：${evt.memberName}\n日期：${evt.date}${evt.slotName ? `（${evt.slotName}）` : ""}\n动作：${act}打卡\n方式：${src}\n请前往移动端「考勤」页审核。`;
  return enqueueNotify({ kind: "review", subtype: "pending", userIds, subject, text, html: mailHtml(subject, text), orgId });
}

/** 考勤审核结果通知 → 打卡人绑定账号（含发分/归档变动与最新余额说明；发分不再单独发积分变动邮件，以本封为准） */
export async function notifyAttendanceReview(
  userId: string | null | undefined,
  evt: {
    memberName: string;
    date: string;
    slotName: string | null;
    result: "done" | "questioned";
    content: string | null;
    issuedPoint: number | null;
    archivedPoint: number | null;
    balanceAfter?: number | null;
    operatorName: string;
  }
) {
  if (!userId) return { queued: 0, skipped: 0 };
  const act = evt.result === "done" ? "完成" : "未完成";
  const subject = `【考勤审核】${evt.date} 打卡已审核：${act}`;
  const lines = [
    `${evt.memberName} 您好：`,
    `您 ${evt.date}${evt.slotName ? `（${evt.slotName}）` : ""} 的考勤记录已被审核为「${act}」。`,
    evt.issuedPoint != null ? `本次发放积分：${evt.issuedPoint > 0 ? "+" : ""}${evt.issuedPoint} 分。` : "本次未发放积分。",
    evt.archivedPoint != null ? `上次发放的 ${evt.archivedPoint} 分流水已归档（复审调整）。` : "",
    evt.balanceAfter != null ? `当前余额：${evt.balanceAfter} 分。` : "",
    evt.content ? `审核意见：${evt.content}` : "",
    `审核人：${evt.operatorName}`,
  ];
  const text = lines.filter(Boolean).join("\n");
  return enqueueNotify({ kind: "review", subtype: "result", userIds: [userId], subject, text, html: mailHtml(subject, text) });
}

/** 被代打提醒 → 被打卡成员绑定账号（kind=review，受 clockProxy 订阅控制；本人打卡不触发） */
export async function notifyProxyClock(
  userId: string | null | undefined,
  evt: {
    orgId?: string | null;
    memberName: string;
    action: "in" | "out";
    date: string;
    slotName: string | null;
    operatorName: string;
    retro: boolean;
  }
) {
  if (!userId) return { queued: 0, skipped: 0 };
  const act = evt.action === "in" ? "上班" : "下班";
  const subject = `【考勤打卡】${evt.operatorName} 为你代打了 ${evt.date} ${act}打卡`;
  const text = `${evt.memberName} 您好：
${evt.operatorName} 已为你${evt.retro ? "补登" : ""} ${evt.date}${evt.slotName ? `（${evt.slotName}）` : ""} 的${act}打卡。
该记录将进入考勤审核，如非本人出勤或信息有误，请尽快联系代打人或组织管理员。
操作人：${evt.operatorName}`;
  return enqueueNotify({ kind: "review", prefField: "clockProxy", userIds: [userId], subject, text, html: mailHtml(subject, text), orgId: evt.orgId ?? null });
}
