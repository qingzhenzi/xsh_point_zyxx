import type { AgentContext, AgentDraft, RawModelPlan } from "./types";
import { normalizeName, parseNumberToken, resolveMember } from "./normalize";
import {
  buildHelp,
  buildNavigatePlan,
  buildPointPlan,
  buildQueryPlan,
  buildSchedulePlan,
  buildUnknown,
  type RequestedPoint,
} from "./planner";

/**
 * 模型输出 → 可确认方案。
 * 这里是信任边界：模型只提供“意图 + 槽位”，权限、成员、日程、分值范围全部由本地重新校验。
 */
export function planFromModel(
  raw: RawModelPlan,
  ctx: AgentContext,
  instruction: string,
  engine: AgentDraft["engine"] = "builtin-ai"
): AgentDraft {
  const intent = String(raw.intent ?? "unknown").trim();
  const confidence = clamp(Number(raw.confidence ?? 0.6), 0, 1);

  if (intent === "point.adjust") {
    const requested: RequestedPoint[] = [];
    if (Array.isArray(raw.entries)) {
      for (const e of raw.entries) {
        const name = String(e?.name ?? e?.memberName ?? "").trim();
        const point = parseNumberToken(e?.point);
        if (name && point != null) requested.push({ name, point, confidence });
      }
    }
    const fallbackPoint = parseNumberToken(raw.point);
    if (!requested.length && Array.isArray(raw.memberNames) && fallbackPoint != null) {
      for (const name of raw.memberNames) {
        if (name) requested.push({ name: String(name), point: fallbackPoint, confidence });
      }
    }
    const result = buildPointPlan(ctx, requested, {
      note: raw.note,
      templateName: raw.templateName,
      slotName: raw.slotName,
      instruction,
      engine,
    });
    result.confidence = Math.min(result.confidence, confidence || result.confidence);
    return result;
  }

  if (intent === "schedule.submit") {
    const title = String(raw.scheduleTitle ?? "").trim();
    const targetType = String(raw.targetType ?? "done").toLowerCase() === "failed" ? "failed" : "done";
    if (!title) return buildUnknown(ctx, instruction);
    return buildSchedulePlan(ctx, {
      title,
      targetType,
      slotName: raw.slotName,
      note: raw.note,
      point: parseNumberToken(raw.point) ?? undefined,
      instruction,
      engine,
    });
  }

  if (intent === "query.my_points") {
    return buildQueryPlan(ctx, "my_points", undefined, engine);
  }
  if (intent === "query.my_schedules") {
    return buildQueryPlan(ctx, "my_schedules", undefined, engine);
  }
  if (intent === "query.member_points") {
    const rawName = Array.isArray(raw.memberNames) ? raw.memberNames[0] : raw.query;
    const name = String(rawName ?? "").trim();
    if (!name) return buildUnknown(ctx, instruction);
    const match = resolveMember(name, ctx.members);
    if (match.status === "ok" && match.member) return buildQueryPlan(ctx, "member_points", match.member, engine);
    if (match.status === "ambiguous") {
      return {
        reply: `「${name}」匹配到多位成员，请选择：`,
        plan: {
          kind: "clarify",
          question: `「${name}」匹配到多位成员，请选择：`,
          options: match.candidates.slice(0, 5).map((c) => ({
            id: c.member.id,
            label: `${c.member.name}（${c.member.balance ?? 0} 分）`,
            value: `${c.member.name}有多少分`,
          })),
        },
        engine,
        confidence,
      };
    }
    return {
      reply: `没有找到成员「${name}」。请检查姓名，或先在成员管理中添加。`,
      engine,
      confidence,
    };
  }

  if (intent === "navigate") {
    const target = String(raw.route ?? raw.query ?? raw.reply ?? "").trim();
    return buildNavigatePlan(ctx, target, engine);
  }

  if (intent === "help") return buildHelp(ctx);

  // 模型主动提问：保留问题，但不产生任何写入
  if (intent === "clarify") {
    const q = String(raw.question ?? raw.reply ?? "请补充更多信息。").trim().slice(0, 200);
    return { reply: q || "请补充更多信息。", engine, confidence };
  }

  if (intent === "unknown" && raw.reply) {
    const reply = sanitizeReply(String(raw.reply));
    return { reply: reply || buildUnknown(ctx, instruction).reply, engine, confidence: Math.min(confidence, 0.5) };
  }

  return buildUnknown(ctx, instruction);
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

/** 模型永远不能说“已执行”；把完成态措辞改成待确认措辞 */
function sanitizeReply(input: string): string {
  return input
    .replace(/已经?(?:为你|帮你)?(?:执行|完成|处理|发放|扣除|提交)(?:了)?/g, "准备执行")
    .replace(/已成功/g, "待确认")
    // 模型回复里不允许出现外链（图片/文本注入时可能是钓鱼地址）
    .replace(/https?:\/\/\S+/gi, "[已移除外部链接]")
    .slice(0, 300)
    .trim();
}

/**
 * 模型可能返回“我”作为成员。把“我”替换为当前成员姓名，
 * 便于后续统一解析（也避免模型直接编造姓名）。
 */
export function expandSelfAliases(raw: RawModelPlan, ctx: AgentContext): RawModelPlan {
  if (!ctx.self) return raw;
  const isSelf = (s: unknown) => {
    const n = normalizeName(String(s ?? ""));
    return ["我", "自己", "本人", "我自己"].includes(n);
  };
  const next: RawModelPlan = { ...raw };
  if (Array.isArray(next.memberNames)) {
    next.memberNames = next.memberNames.map((n) => (isSelf(n) ? ctx.self!.name : n));
  }
  if (Array.isArray(next.entries)) {
    next.entries = next.entries.map((e) => (isSelf(e?.name) ? { ...e, name: ctx.self!.name } : e));
  }
  return next;
}
