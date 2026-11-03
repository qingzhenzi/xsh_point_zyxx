import { attendanceApi, orgApi } from "@/api";
import type { AgentContext, AgentPlan, ExecuteResult } from "./types";
import { formatSignedPoint } from "./normalize";

/**
 * 执行已由用户确认的方案。
 * 只调用现有业务 API；不经过任何 AI/网络推理服务。
 * 后端仍会做权限与数据归属校验，这里是第二道防线。
 */
export async function executePlan(plan: AgentPlan, ctx: AgentContext): Promise<ExecuteResult> {
  if (plan.kind === "point.adjust") {
    if (!ctx.canExecPoint) return { ok: false, text: "当前账号没有发分权限，操作已取消。" };
    if (!plan.entries.length) return { ok: false, text: "没有可执行的成员。" };
    if (!ctx.orgId) return { ok: false, text: "组织上下文已失效，请重新进入。" };

    const planNote = plan.note?.trim() || undefined;
    const pointTemplateId = plan.template?.id;
    const timeSlotId = plan.slot?.id;

    // 按「分值 + 独立备注」分组：多人备注不同时要分别调用，备注不能串
    const groups = new Map<string, { point: number; note?: string; entries: typeof plan.entries }>();
    for (const entry of plan.entries) {
      const entryNote = entry.note?.trim() || planNote;
      const key = `${entry.point}\u0000${entryNote ?? ""}`;
      const g = groups.get(key) ?? { point: entry.point, note: entryNote, entries: [] };
      g.entries.push(entry);
      groups.set(key, g);
    }

    const success: string[] = [];
    const failures: string[] = [];

    for (const { point, note, entries } of groups.values()) {
      try {
        if (entries.length === 1) {
          const r = await orgApi.execPoint({
            orgId: ctx.orgId,
            orgMemberId: entries[0].memberId,
            action: "add",
            point,
            ...(note && { note }),
            ...(pointTemplateId && { pointTemplateId }),
            ...(timeSlotId && { timeSlotId }),
          });
          success.push(`${entries[0].memberName} ${formatSignedPoint(point)}（余额 ${r.balance}）`);
        } else {
          const r = await orgApi.execPointBatch({
            orgId: ctx.orgId,
            orgMemberIds: entries.map((e) => e.memberId),
            action: "add",
            point,
            ...(note && { note }),
            ...(pointTemplateId && { pointTemplateId }),
            ...(timeSlotId && { timeSlotId }),
          });
          for (const row of r.results) success.push(`${row.name} ${formatSignedPoint(point)}（余额 ${row.balance}）`);
          for (const row of r.skipped) failures.push(`${row.name ?? row.orgMemberId}：${row.reason}`);
        }
      } catch (e) {
        failures.push(`${entries.map((x) => x.memberName).join("、")}：${errorText(e)}`);
      }
    }

    if (success.length && failures.length) {
      return {
        ok: true,
        text: `部分完成：\n${success.join("\n")}\n未完成：\n${failures.join("\n")}`,
      };
    }
    if (success.length) return { ok: true, text: `已完成：\n${success.join("\n")}` };
    return { ok: false, text: `执行失败：${failures.join("\n") || "未知错误"}` };
  }

  if (plan.kind === "schedule.batchSubmit") {
    if (!ctx.canSubmitSchedule) return { ok: false, text: "当前账号没有提交日程的权限，操作已取消。" };
    const success: string[] = [];
    const failures: string[] = [];
    for (const item of plan.items) {
      try {
        await orgApi.mySchedule.submit(item.scheduleId, {
          targetType: item.targetType,
          ...(item.slot?.id && { scheduleSlotId: item.slot.id }),
          ...(item.note && { content: item.note }),
          ...(item.point != null && { point: item.point }),
        });
        success.push(`「${item.scheduleTitle}」${item.targetType === "done" ? "完成" : "失败"}${item.slot ? `（${item.slot.name}）` : ""}`);
      } catch (e) {
        failures.push(`「${item.scheduleTitle}」：${errorText(e)}`);
      }
    }
    if (success.length && failures.length) {
      return { ok: true, text: `部分完成：\n${success.join("\n")}\n未完成：\n${failures.join("\n")}` };
    }
    if (success.length) return { ok: true, text: `已提交 ${success.length} 个日程：\n${success.join("\n")}` };
    return { ok: false, text: `提交失败：${failures.join("\n") || "未知错误"}` };
  }

  if (plan.kind === "attendance.clock") {
    if (!ctx.orgId) return { ok: false, text: "组织上下文已失效，请重新进入。" };
    const allowed =
      ctx.isOwner ||
      ctx.isOwnerAnywhere ||
      ctx.perms.includes("member.attendance.proxy") ||
      ctx.perms.includes("org.attendance.manage");
    if (!allowed) return { ok: false, text: "当前账号没有「上班代打卡」权限，操作已取消。" };
    if (!plan.entries.length) return { ok: false, text: "没有可打卡的成员。" };

    const actionText = plan.action === "in" ? "上班" : "下班";
    const note = plan.note?.trim() || undefined;
    const date = plan.date;
    // 组织配置「打卡原因必填」时，模型/用户可能没给备注：按事实补一句“代打卡”再试一次，
    // 不编造原因（不写“迟到/请假”这类用户没说的内容）。
    const callWith = async <T>(fn: (n: string) => Promise<T>): Promise<T> => {
      try {
        return await fn(note ?? "");
      } catch (e) {
        const msg = errorText(e);
        if (!note && /原因/.test(msg)) return await fn("代打卡");
        throw e;
      }
    };

    try {
      if (plan.entries.length === 1) {
        const one = plan.entries[0];
        const r = await callWith((n) =>
          attendanceApi.clockFor({
            orgId: ctx.orgId,
            orgMemberId: one.memberId,
            action: plan.action,
            ...(date && { date }),
            ...(plan.slot?.id && { timeSlotId: plan.slot.id }),
            ...(n && { note: n }),
          })
        );
        return {
          ok: true,
          text: `已代打卡：${one.memberName} ${actionText}${date ? `（${date}）` : ""}${plan.slot ? ` · ${plan.slot.name}` : ""}${r.status ? ` · ${r.status}` : ""}。`,
        };
      }
      const r = await callWith((n) =>
        attendanceApi.clockBatch({
          orgId: ctx.orgId,
          memberIds: plan.entries.map((e) => e.memberId),
          action: plan.action,
          ...(date && { date }),
          ...(plan.slot?.id && { timeSlotId: plan.slot.id }),
          ...(n && { note: n }),
        })
      );
      const success = (r.results ?? []).filter((x) => x.ok).map((x) => x.name);
      const failures = (r.results ?? []).filter((x) => !x.ok).map((x) => `${x.name}：${x.error ?? "失败"}`);
      if (success.length && failures.length) {
        return { ok: true, text: `部分完成：\n${success.join("、")} 已代打卡${actionText}\n未完成：\n${failures.join("\n")}` };
      }
      if (success.length) {
        return { ok: true, text: `已代打卡${actionText} ${success.length} 人${date ? `（${date}）` : ""}：\n${success.join("、")}` };
      }
      return { ok: false, text: `代打卡失败：${failures.join("\n") || "未知错误"}` };
    } catch (e) {
      return { ok: false, text: `代打卡失败：${errorText(e)}` };
    }
  }

  if (plan.kind === "schedule.submit") {
    if (!ctx.canSubmitSchedule) return { ok: false, text: "当前账号没有提交日程的权限，操作已取消。" };
    try {
      await orgApi.mySchedule.submit(plan.scheduleId, {
        targetType: plan.targetType,
        ...(plan.slot?.id && { scheduleSlotId: plan.slot.id }),
        ...(plan.note && { content: plan.note }),
        ...(plan.point != null && { point: plan.point }),
      });
      return {
        ok: true,
        text: `已提交「${plan.scheduleTitle}」的${plan.targetType === "done" ? "完成" : "失败"}申请${plan.slot ? `（${plan.slot.name}）` : ""}，等待审核。`,
      };
    } catch (e) {
      return { ok: false, text: `提交失败：${errorText(e)}` };
    }
  }

  return { ok: false, text: "这个方案不需要执行。" };
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "未知错误");
}
