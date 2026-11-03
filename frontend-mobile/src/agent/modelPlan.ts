import type { AgentContext, AgentDraft, AgentMember, RawModelPlan } from "./types";
import { normalizeName, parseNumberToken, resolveMember } from "./normalize";
import { resolveRoute } from "./routes";
import { enrichNote, extractDate, extractNote, extractSlot, extractTemplate } from "./meta";
import { mergeDrafts } from "./compound";
import {
  buildCompareQuery,
  buildHelp,
  buildMultiMemberQuery,
  buildNavigatePlan,
  buildPointPlan,
  buildQueryPlan,
  buildRankingQuery,
  buildAttendanceClockPlan,
  buildScheduleBatchPlan,
  buildSchedulePlan,
  buildThresholdQuery,
  buildUnknown,
  splitScheduleTitles,
  type RequestedPoint,
} from "./planner";

/**
 * 模型输出 → 可确认方案。
 * 这里是信任边界：模型只提供“意图 + 槽位”，权限、成员、日程、分值范围全部由本地重新校验。
 */
/**
 * 查询类意图：模型已经调过只读工具、拿到了真实数据，reply 里就是结论。
 * 本地 ctx 只有成员余额，没有流水/考勤/趋势——所以工具调用后必须以模型的
 * reply 为准，绝不能退回 ctx 重建（那样会把工具结果丢掉）。
 *
 * 仅当 reply 缺失或只是"占位符"（如「查询积分排行」，没带任何结论）时，
 * 才退回本地 builder 兜底——此时模型没调工具、只用 ctx 就能答。
 */
function queryDraftFromModel(
  raw: RawModelPlan,
  ctx: AgentContext,
  engine: AgentDraft["engine"],
  confidence: number,
  fallback: () => AgentDraft
): AgentDraft {
  const reply = sanitizeReply(String(raw.reply ?? "").trim());
  // 占位符的判据不是长度，而是「有没有结论」：至少要出现数字（分值/人数/条数/日期）
  // 或一位已知成员姓名。像「查询积分排行」「查询你今天待处理的日程」都不算结论。
  const hasData =
    /\d/.test(reply) || ctx.members.some((m) => m.name && reply.includes(m.name));
  if (reply.length >= 8 && hasData) {
    return { reply, engine, confidence };
  }
  return fallback();
}

export function planFromModel(
  raw: RawModelPlan,
  ctx: AgentContext,
  instruction: string,
  engine: AgentDraft["engine"] = "external-api"
): AgentDraft {
  const operations = Array.isArray(raw.operations)
    ? raw.operations.filter((op): op is RawModelPlan => !!op && typeof op === "object" && !!op.intent)
    : [];
  if (operations.length > 1) {
    const drafts = operations.map((op) => planFromOne(op, ctx, instruction, engine));
    return mergeDrafts(drafts);
  }
  return planFromOne(operations.length === 1 ? operations[0] : raw, ctx, instruction, engine);
}

/** 单个动作的映射；不递归 operations，避免模型套娃 */
function planFromOne(
  raw: RawModelPlan,
  ctx: AgentContext,
  instruction: string,
  engine: AgentDraft["engine"]
): AgentDraft {
  const intent = String(raw.intent ?? "unknown").trim();
  const confidence = clamp(Number(raw.confidence ?? 0.6), 0, 1);

  // 站外链接一律不生成导航方案（即使模型想“澄清”）
  if (/https?:\/\/|www\./i.test(instruction) && !resolveRoute(instruction, ctx)) {
    return {
      reply: "只能打开应用内页面；站外链接不会打开。",
      engine,
      confidence: 0.95,
    };
  }

  if (intent === "point.adjust") {
    const metaSlot = extractSlot(instruction, ctx).slotName;
    const metaTemplate = extractTemplate(instruction, ctx).template?.name;
    const metaNote = extractNote(instruction).note;
    const templateName = raw.templateName ?? metaTemplate;
    const slotName = raw.slotName ?? metaSlot;
    // 场景化备注：用户/模型没写日期就补日期；完全没给备注但有模板/时段时，按事实合成
    const rawPointSum = (() => {
      if (Array.isArray(raw.entries) && raw.entries.length) {
        return raw.entries.reduce((sum, e) => sum + (parseNumberToken(e?.point) ?? 0), 0);
      }
      return parseNumberToken(raw.point) ?? undefined;
    })();
    const note = enrichNote({
      note: raw.note ?? metaNote,
      date: extractDate(instruction, ctx.now),
      now: ctx.now,
      templateName,
      slotName,
      scenario: "point",
      ...(rawPointSum != null && { point: rawPointSum }),
    });
    const requested: RequestedPoint[] = [];
    if (Array.isArray(raw.entries)) {
      for (const e of raw.entries) {
        const name = String(e?.name ?? e?.memberName ?? "").trim();
        const point = parseNumberToken(e?.point);
        const entryNote = String(e?.note ?? "").trim().slice(0, 200) || undefined;
        if (name && point != null) requested.push({ name, point, note: entryNote, confidence });
      }
    }
    const fallbackPoint = parseNumberToken(raw.point);
    let point = fallbackPoint;
    // 只说模板、不说分值：固定模板用模板分；范围模板则让用户补分值
    if (!requested.length && point == null && templateName) {
      const tpl = findTemplate(ctx, templateName);
      if (tpl) {
        const fixed = tpl.minPoint == null && tpl.maxPoint == null;
        if (fixed) point = tpl.point;
        else {
          return {
            reply: `模板「${tpl.name}」允许 ${tpl.minPoint ?? "不限"}~${tpl.maxPoint ?? "不限"} 分，请给出具体分值。`,
            plan: { kind: "clarify", question: `模板「${tpl.name}」允许 ${tpl.minPoint ?? "不限"}~${tpl.maxPoint ?? "不限"} 分，请给出具体分值。`, options: [] },
            engine,
            confidence,
          };
        }
      }
    }
    if (!requested.length && Array.isArray(raw.memberNames) && point != null) {
      for (const name of raw.memberNames) {
        if (name) requested.push({ name: String(name), point, confidence });
      }
    }
    if (!requested.length && templateName && point != null && raw.query) {
      // 少数模型把成员放在 query 字段里；仍走统一的成员校验
      requested.push({ name: String(raw.query), point, confidence });
    }
    const result = buildPointPlan(ctx, requested, {
      note,
      templateName,
      slotName,
      instruction,
      engine,
    });
    result.confidence = Math.min(result.confidence, confidence || result.confidence);
    return result;
  }

  // 系统内置功能识别：代打卡走考勤（clockFor / clockBatch），不是积分调整
  if (intent === "attendance.clock" || intent === "attendance.proxy_clock") {
    const action = String(raw.clockAction ?? "").toLowerCase() === "out" ? "out" : "in";
    const entryNames = Array.isArray(raw.entries)
      ? raw.entries.map((e) => String(e?.name ?? e?.memberName ?? "").trim()).filter(Boolean)
      : [];
    const names = Array.isArray(raw.memberNames) && raw.memberNames.length
      ? raw.memberNames.map((x) => String(x ?? "").trim()).filter(Boolean)
      : entryNames;
    const date = (String(raw.date ?? "").trim() || extractDate(instruction, ctx.now) || undefined) as string | undefined;
    const slotName = raw.slotName ?? extractSlot(instruction, ctx).slotName;
    const clockNote = enrichNote({
      note: raw.note ?? extractNote(instruction).note,
      date,
      now: ctx.now,
      slotName,
      scenario: "clock",
      action,
    });
    return buildAttendanceClockPlan(
      ctx,
      names.map((name) => ({ name, confidence })),
      {
        action,
        ...(date && { date }),
        slotName,
        note: clockNote,
        instruction,
        engine,
      }
    );
  }

  if (intent === "schedule.submit") {
    const rawTitles = Array.isArray(raw.scheduleTitles)
      ? raw.scheduleTitles.map((x) => String(x ?? "").trim()).filter(Boolean)
      : [];
    const single = String(raw.scheduleTitle ?? "").trim();
    const titles = (rawTitles.length ? rawTitles : single ? splitScheduleTitles(single) : []).filter(Boolean);
    if (!titles.length) return buildUnknown(ctx, instruction);
    const targetType = String(raw.targetType ?? "done").toLowerCase() === "failed" ? "failed" : "done";
    const opts = {
      title: titles[0],
      targetType,
      slotName: raw.slotName ?? extractSlot(instruction, ctx).slotName,
      // 没写说明时也补：日期 + 提交完成/失败申请 + 日程标题，便于审核追溯
      note: enrichNote({
        note: raw.note ?? extractNote(instruction).note,
        date: extractDate(instruction, ctx.now),
        now: ctx.now,
        scenario: "schedule",
        action: targetType === "failed" ? "failed" : "done",
        scheduleTitle: titles.length > 1 ? `${titles.length} 个日程` : titles[0],
      }),
      point: parseNumberToken(raw.point) ?? undefined,
      instruction,
      engine,
    } as const;
    if (titles.length > 1 || /所有|全部/.test(titles[0])) {
      return buildScheduleBatchPlan(ctx, titles, opts);
    }
    return buildSchedulePlan(ctx, opts);
  }

  if (intent === "query.my_points") {
    return queryDraftFromModel(raw, ctx, engine, confidence, () => buildQueryPlan(ctx, "my_points", undefined, engine));
  }
  if (intent === "query.my_schedules") {
    return queryDraftFromModel(raw, ctx, engine, confidence, () => buildQueryPlan(ctx, "my_schedules", undefined, engine));
  }
  if (intent === "query.member_points") {
    const names = Array.isArray(raw.memberNames) && raw.memberNames.length
      ? raw.memberNames.map((x) => String(x ?? "").trim()).filter(Boolean)
      : [String(raw.query ?? "").trim()].filter(Boolean);
    if (!names.length) return buildUnknown(ctx, instruction);
    const resolved: AgentMember[] = [];
    for (const name of names) {
      const match = resolveMember(name, ctx.members);
      if (match.status === "ok" && match.member) {
        if (!resolved.some((m) => m.id === match.member!.id)) resolved.push(match.member);
        continue;
      }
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
    if (resolved.length > 1) {
      return queryDraftFromModel(raw, ctx, engine, confidence, () => buildMultiMemberQuery(resolved, engine));
    }
    return queryDraftFromModel(raw, ctx, engine, confidence, () => buildQueryPlan(ctx, "member_points", resolved[0], engine));
  }

  if (intent === "query.ranking") {
    const limit = parseNumberToken(raw.limit) ?? 5;
    return queryDraftFromModel(raw, ctx, engine, confidence, () => buildRankingQuery(ctx, limit, engine));
  }

  if (intent === "query.compare") {
    const names = Array.isArray(raw.memberNames) ? raw.memberNames.map((x) => String(x ?? "").trim()).filter(Boolean) : [];
    if (names.length < 2) return buildUnknown(ctx, instruction);
    const a = resolveMember(names[0], ctx.members);
    const b = resolveMember(names[1], ctx.members);
    if (a.status === "ok" && a.member && b.status === "ok" && b.member) {
      return queryDraftFromModel(raw, ctx, engine, confidence, () => buildCompareQuery(a.member!, b.member!, engine));
    }
    return {
      reply: `没有找到「${a.status === "ok" ? names[1] : names[0]}」，请检查姓名。`,
      engine,
      confidence,
    };
  }

  if (intent === "query.threshold") {
    const threshold = parseNumberToken(raw.point);
    if (threshold == null) return buildUnknown(ctx, instruction);
    return queryDraftFromModel(raw, ctx, engine, confidence, () => buildThresholdQuery(ctx, threshold, engine));
  }

  if (intent === "navigate") {
    // 原文里的“积分流水/成员管理”等关键词比模型猜的路径更可靠（模型常把流水写成 /points）
    const byInstruction = resolveRoute(instruction, ctx);
    if (byInstruction) return buildNavigatePlan(ctx, byInstruction.path, engine);
    // 模型经常给出不在白名单里的路径（如 /points-history）；依次尝试 route/query/reply/原文
    for (const candidate of [raw.route, raw.query, raw.reply, instruction]) {
      const target = String(candidate ?? "").trim();
      if (!target) continue;
      const draft = buildNavigatePlan(ctx, target, engine);
      if (draft.plan?.kind === "navigate") return draft;
    }
    return buildNavigatePlan(ctx, String(raw.route ?? raw.query ?? raw.reply ?? instruction ?? ""), engine);
  }

  if (intent === "answer") {
    const reply = sanitizeReply(String(raw.reply ?? "").trim());
    if (!reply) return buildUnknown(ctx, instruction);
    return { reply: reply.slice(0, 1200), engine, confidence };
  }

  if (intent === "help") return buildHelp(ctx);

  // 模型主动提问：保留问题，但不产生任何写入；把 options 也转成可点选项
  if (intent === "clarify" || (intent === "unknown" && (raw.question || looksLikeQuestion(String(raw.reply ?? ""))))) {
    const q = String(raw.question ?? raw.reply ?? "请补充更多信息。").trim().slice(0, 200);
    const options = Array.isArray(raw.options)
      ? raw.options.map((x, i) => ({ id: `opt_${i}`, label: String(x), value: String(x) })).filter((x) => x.label)
      : [];
    return {
      reply: q || "请补充更多信息。",
      plan: { kind: "clarify", question: q || "请补充更多信息。", options },
      engine,
      confidence: Math.min(confidence, 0.6),
    };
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

function findTemplate(ctx: AgentContext, name: string) {
  const q = normalizeName(name);
  if (!q) return undefined;
  return ctx.templates.find((t) => {
    const n = normalizeName(t.name);
    return n === q || n.includes(q) || q.includes(n);
  });
}

function looksLikeQuestion(text: string): boolean {
  return /[?？]|请(?:确认|选择|告诉|补充|说明)|哪(?:个|位|一)|是不是|多少分/.test(text);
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
  if (Array.isArray(next.operations)) {
    next.operations = next.operations.map((op) => expandSelfAliases(op, ctx));
  }
  return next;
}
