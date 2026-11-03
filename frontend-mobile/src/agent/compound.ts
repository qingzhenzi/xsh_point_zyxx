import type { AgentDraft, PointEntry, ScheduleBatchPlan } from "./types";
import { formatSignedPoint } from "./normalize";

/**
 * 模型一次返回多个动作（operations）时的合并：
 * - 同模板/时段的积分合并成一张卡；
 * - 多个日程合并成批量日程卡；
 * - 不同类型的动作保留为 followups，分别确认。
 *
 * 注意：不在客户端用正则拆句；多动作由大模型自己输出。
 */
function sameMeta(a: any, b: any): boolean {
  return (a?.template?.id ?? "") === (b?.template?.id ?? "") && (a?.slot?.id ?? "") === (b?.slot?.id ?? "") && (a?.note ?? "") === (b?.note ?? "");
}

function mergePointDrafts(drafts: AgentDraft[]): AgentDraft | null {
  if (drafts.length < 2) return null;
  const plans = drafts.map((d) => d.plan);
  if (!plans.every((p) => p?.kind === "point.adjust")) return null;
  const first = plans[0] as Extract<NonNullable<(typeof plans)[number]>, { kind: "point.adjust" }>;
  if (!plans.every((p) => p?.kind === "point.adjust" && sameMeta(p, first))) return null;

  const map = new Map<string, PointEntry>();
  for (const plan of plans) {
    if (plan?.kind !== "point.adjust") continue;
    for (const entry of plan.entries) {
      const prev = map.get(entry.memberId);
      if (prev) {
        prev.point += entry.point;
        prev.confidence = Math.min(prev.confidence ?? 1, entry.confidence ?? 1);
      } else {
        map.set(entry.memberId, { ...entry });
      }
    }
  }
  const entries = [...map.values()];
  if (!entries.length) return null;
  const total = entries.reduce((sum, e) => sum + e.point, 0);
  const warnings = drafts.map((d) => d.warning).filter(Boolean) as string[];
  return {
    reply: `准备为 ${entries.length} 位成员调整积分，合计 ${formatSignedPoint(total)} 分。请核对后确认执行。`,
    plan: {
      kind: "point.adjust",
      entries,
      ...(first.note ? { note: first.note } : {}),
      ...(first.template ? { template: first.template } : {}),
      ...(first.slot ? { slot: first.slot } : {}),
      instruction: drafts.map((d) => (d.plan?.kind === "point.adjust" ? d.plan.instruction : "")).filter(Boolean).join("；"),
    },
    engine: drafts[0].engine,
    confidence: Math.min(...drafts.map((d) => d.confidence)),
    warning: warnings.length ? [...new Set(warnings)].join("；") : undefined,
    memory: entries.length === 1 ? { memberName: entries[0].memberName, memberId: entries[0].memberId } : undefined,
  };
}

function mergeScheduleDrafts(drafts: AgentDraft[]): AgentDraft | null {
  if (drafts.length < 2) return null;
  const items: ScheduleBatchPlan["items"] = [];
  for (const draft of drafts) {
    if (draft.plan?.kind === "schedule.submit") {
      items.push({
        scheduleId: draft.plan.scheduleId,
        scheduleTitle: draft.plan.scheduleTitle,
        targetType: draft.plan.targetType,
        ...(draft.plan.slot && { slot: draft.plan.slot }),
        ...(draft.plan.note && { note: draft.plan.note }),
        ...(draft.plan.point != null && { point: draft.plan.point }),
      });
    } else if (draft.plan?.kind === "schedule.batchSubmit") {
      items.push(...draft.plan.items);
    } else {
      return null;
    }
  }
  const seen = new Set<string>();
  const unique = items.filter((x) => (seen.has(x.scheduleId) ? false : (seen.add(x.scheduleId), true)));
  if (unique.length < 2) return null;
  const warnings = drafts.map((d) => d.warning).filter(Boolean) as string[];
  return {
    reply: `准备提交 ${unique.length} 个日程：${unique.map((x) => `「${x.scheduleTitle}」`).join("、")}。请核对后确认执行。`,
    plan: {
      kind: "schedule.batchSubmit",
      items: unique,
      instruction: drafts.map((d) => d.plan?.kind === "schedule.submit" || d.plan?.kind === "schedule.batchSubmit" ? d.plan.instruction : "").filter(Boolean).join("；"),
    },
    engine: drafts[0].engine,
    confidence: Math.min(...drafts.map((d) => d.confidence)),
    warning: warnings.length ? [...new Set(warnings)].join("；") : undefined,
  };
}

/**
 * 合并拆分后的多个草案：
 * - 纯积分动作合并成一张卡（同一模板/时段/备注）；
 * - 纯日程动作合并成批量日程卡；
 * - 其余保留第一项为主，后面作为 followups 分别展示、分别确认。
 */
export function mergeDrafts(drafts: AgentDraft[]): AgentDraft {
  const useful = drafts.filter((d) => d.plan || d.confidence >= 0.5 || !/还没理解|暂时没理解/.test(d.reply));
  const list = useful.length ? useful : drafts;
  if (!list.length) return drafts[0];
  if (list.length === 1) return list[0];

  const point = mergePointDrafts(list);
  if (point) return point;
  const schedule = mergeScheduleDrafts(list);
  if (schedule) return schedule;

  // 主项如果是低置信的“没理解”，把第一个有方案/高置信的项提到前面
  let primaryIndex = 0;
  if (!list[0].plan && list[0].confidence < 0.5) {
    const idx = list.findIndex((d) => !!d.plan || d.confidence >= 0.6);
    if (idx > 0) primaryIndex = idx;
  }
  const primary = list[primaryIndex];
  const rest = list.filter((_, i) => i !== primaryIndex);
  return { ...primary, followups: rest };
}
