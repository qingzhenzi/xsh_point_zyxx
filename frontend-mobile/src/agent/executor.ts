import { orgApi } from "@/api";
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

    const note = plan.note?.trim() || undefined;
    const pointTemplateId = plan.template?.id;
    const timeSlotId = plan.slot?.id;

    const groups = new Map<number, typeof plan.entries>();
    for (const entry of plan.entries) {
      const list = groups.get(entry.point) ?? [];
      list.push(entry);
      groups.set(entry.point, list);
    }

    const success: string[] = [];
    const failures: string[] = [];

    for (const [point, entries] of groups) {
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
