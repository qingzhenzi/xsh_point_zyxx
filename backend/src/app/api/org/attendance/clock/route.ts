import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { canWriteOrg } from "@/lib/org";
import { clockAttendance, getAttendanceContext, FIXED_SLOT_KEY, localDateAndMinute } from "@/lib/attendance";
import { attendanceCodeExempt, verifyAttendanceCode, consumeAttendanceCode, canProxyAttendance } from "@/lib/attendance-verify";
import { notifyAttendanceClock, notifyProxyClock } from "@/lib/notify";
import { saveUpload, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota, deleteStoredFile } from "@/lib/storage";

const clockSchema = z.object({
  orgId: z.string().min(1),
  /** 打卡对象成员（缺省 = 本人；为他人打卡需 member.attendance.proxy） */
  orgMemberId: z.string().optional(),
  /** in 上班 / out 下班 */
  action: z.enum(["in", "out"]),
  /** 归属日期 yyyy-MM-dd（缺省 = 今天；过去日期为补登，受配置 retroDays 限制） */
  date: z.string().optional(),
  /** 时段 id（时段模式必填；固定模式不传） */
  timeSlotId: z.string().optional(),
  /** 打卡原因（配置 requireNote 时必填） */
  note: z.string().max(500).optional().nullable(),
  /** 邮件验证码（6 位；超管/owner/持考勤或代打权限者豁免） */
  code: z.string().trim().length(6, "验证码为 6 位数字").optional(),
  /** 暂存附件 id（先传后提） */
  attachmentIds: z.array(z.string()).max(10).optional(),
});

/**
 * 上班打卡：本人打卡，或持「上班代打卡」权限的成员为他人打卡。
 * 支持multipart（files 直传）或 JSON（attachmentIds 引用暂存件）两种附件方式；
 * 打卡原因按组织配置必填/选填；所有动作写事件流（AttendanceEvent + 附件）。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    // JSON 与 multipart 双协议：multipart 时 data 字段承载 JSON、files 为附件
    const ct = req.headers.get("content-type") ?? "";
    const isForm = ct.includes("multipart/form-data");
    let parsedRaw: z.infer<typeof clockSchema> | null = null;
    let form: FormData | null = null;
    if (isForm) {
      form = await req.formData().catch(() => null);
      if (!form) return fail("缺少表单数据", 400);
      const dataRaw = form.get("data");
      let json: unknown = null;
      try {
        json = typeof dataRaw === "string" ? JSON.parse(dataRaw) : null;
      } catch {
        return fail("data 字段需为合法 JSON", 400);
      }
      const parsedForm = clockSchema.safeParse(json);
      if (!parsedForm.success) return fail(zodMessage(parsedForm.error));
      parsedRaw = parsedForm.data;
    } else {
      const body = await req.json().catch(() => null);
      const parsed = clockSchema.safeParse(body);
      if (!parsed.success) return fail(zodMessage(parsed.error));
      parsedRaw = parsed.data;
    }

    const { orgId, action, date, timeSlotId, note, attachmentIds } = parsedRaw;
    const targetId = parsedRaw.orgMemberId || "";

    // 操作人成员档案（本人打卡资格；管理账号可无绑定，仅能代打卡）
    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true, name: true, permissions: true },
    });
    if (!self && !targetId) {
      // 无档案且未指定代打对象：持代打卡权限者引导选择对象，其余照旧 404
      if (await canProxyAttendance(auth.user, orgId)) {
        return fail("你不在该组织成员名单中，请选择代打卡对象", 400);
      }
      return fail("未找到你在该组织的成员档案", 404);
    }

    const finalTargetId = targetId || self!.id;
    const isProxy = !self || finalTargetId !== self.id;

    // 代打卡资格：superadmin/owner 越权；成员持 member.attendance.proxy；或组织用户持考勤管理权限
    // 超期补卡豁免（org.attendance.manage）：仅限管理，且 clockTx 内强制详细备注
    const manageOverride = (await canWriteOrg(auth.user, orgId, "org.attendance.manage")).ok;
    if (isProxy && !(await canProxyAttendance(auth.user, orgId, self?.permissions))) {
      return fail("无上班代打卡权限", 403);
    }

    // 打卡邮件验证码：超管/组织 owner/持考勤管理、考勤审核或上班代打卡权限者豁免；其余必须验证
    const codeExempt = await attendanceCodeExempt(auth.user, orgId);
    if (!codeExempt) {
      if (!parsedRaw.code) return fail("请输入邮件验证码完成打卡", 400, { needCode: true });
      await verifyAttendanceCode(auth.user, parsedRaw.code);
    }

    // 打卡原因必填校验（按组织配置）
    const { setting } = await getAttendanceContext(orgId);
    if (!setting || !setting.enabled) return fail("该组织未启用上班打卡", 400);
    const noteTrim = note?.trim() || "";
    if (setting.requireNote && !noteTrim) return fail("请填写打卡原因", 400);

    // 附件预检（事务外）：直传文件数量/大小/空文件/配额 + 暂存件归属
    const stagingIds = attachmentIds ?? [];
    let pendingFiles: File[] = [];
    if (form) {
      pendingFiles = form.getAll("files").filter((f): f is File => f instanceof File);
      if (pendingFiles.length) {
        const maxSize = await getMaxAttachmentSize();
        const maxCount = await getMaxAttachmentsPerLog();
        if (pendingFiles.length + stagingIds.length > maxCount) return fail(`附件数量不能超过 ${maxCount} 个`, 400);
        for (const f of pendingFiles) {
          if (f.size > maxSize) return fail(`附件「${f.name}」超过 ${Math.round(maxSize / 1024 / 1024)}MB 限制`, 400);
          if (f.size === 0) return fail(`附件「${f.name}」为空文件`, 400);
        }
        await assertOrgQuota(orgId, pendingFiles.reduce((s, f) => s + f.size, 0));
      }
    }
    if (stagingIds.length) {
      const staged = await prisma.attachmentStaging.findMany({
        where: { id: { in: stagingIds }, orgId, userId: auth.user.id },
      });
      if (staged.length !== stagingIds.length) return fail("部分上传附件已失效或不存在，请重新上传", 400);
    }

    // 打卡 + 事件流落库
    const { record, eventId, round } = await clockAttendance({
      orgId,
      orgMemberId: finalTargetId,
      byMemberId: self?.id ?? null,
      manageOverride,
      byUserId: auth.user.id,
      byName: auth.user.name,
      proxy: isProxy,
      action,
      date,
      timeSlotId: setting.useTimeSlots ? timeSlotId : undefined,
      note: noteTrim || null,
    });

    // 打卡成功：消费验证码（一次性；失败不消费，重提无需重新发码）
    if (!codeExempt) await consumeAttendanceCode(auth.user.id);

    // 附件转正到本次打卡事件（直传落盘 / 暂存引用）
    try {
      if (pendingFiles.length) {
        const saved = [];
        for (const f of pendingFiles) saved.push(await saveUpload(orgId, f));
        await prisma.attendanceEventAttachment.createMany({
          data: saved.map((a) => ({ ...a, orgId, eventId })),
        });
      }
      if (stagingIds.length) {
        const staged = await prisma.attachmentStaging.findMany({
          where: { id: { in: stagingIds }, orgId, userId: auth.user.id },
        });
        await prisma.$transaction([
          prisma.attendanceEventAttachment.createMany({
            data: staged.map((s) => ({
              orgId: s.orgId,
              eventId,
              fileName: s.fileName,
              fileSize: s.fileSize,
              mimeType: s.mimeType,
              storageKey: s.storageKey,
            })),
          }),
          prisma.attachmentStaging.deleteMany({ where: { id: { in: staged.map((s) => s.id) } } }),
        ]);
      }
    } catch (err) {
      // 附件失败不影响打卡本身（打卡已生效）；抛错由上层返回失败，但打卡与事件已在库
      console.error("[attendance/clock] 附件转正失败", err);
    }

    const target = isProxy
      ? await prisma.orgMember.findUnique({ where: { id: finalTargetId }, select: { name: true, userId: true } })
      : null;
    const memberName = target?.name ?? self?.name ?? auth.user.name;

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "create",
      targetType: "考勤记录",
      targetId: record.id,
      targetLabel: target ? `${target.name} ${record.date}` : record.date,
      detail: briefDetail({
        action,
        proxy: isProxy,
        verified: !codeExempt,
        operatorMemberId: self?.id ?? null,
        slot: record.slotKey !== FIXED_SLOT_KEY ? record.slotKey : undefined,
        ...(noteTrim && { note: noteTrim }),
        ...(stagingIds.length && { attachments: stagingIds.length + pendingFiles.length }),
      }),
    });

    // 通知有日程/考勤审核权限的管理者（队列异步，失败不阻断打卡）
    const { tz } = await getAttendanceContext(orgId);
    const todayStr = localDateAndMinute(new Date(), tz).date;
    const slotName = record.slotKey !== FIXED_SLOT_KEY
      ? (await prisma.timeSlot.findUnique({ where: { id: record.slotKey }, select: { name: true } }))?.name ?? null
      : null;
    notifyAttendanceClock(orgId, {
      memberName,
      action,
      date: record.date,
      slotName,
      proxy: isProxy,
      operatorName: auth.user.name,
      retro: record.date < todayStr,
    }).catch(() => {});

    // 被代打提醒 → 目标成员绑定账号（仅代打时触发；受 clockProxy 订阅控制，失败不阻断）
    if (isProxy) {
      notifyProxyClock(target?.userId, {
        orgId,
        memberName,
        action,
        date: record.date,
        slotName,
        operatorName: auth.user.name,
        retro: record.date < todayStr,
      }).catch(() => {});
    }

    return ok({ ...record, round, proxy: isProxy, targetName: target?.name ?? null });
  } catch (e) {
    return handleError(e, "org/attendance/clock");
  }
}
