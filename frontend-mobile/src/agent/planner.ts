import type {
  AgentContext,
  AgentDraft,
  AgentMember,
  AgentPlan,
  AgentScheduleLite,
  ClarifyPlan,
  PointEntry,
  ScheduleBatchPlan,
} from "./types";
import { formatSignedPoint, normalizeName, normalizeText, resolveMember } from "./normalize";
import { allowedRoutes, resolveRoute } from "./routes";

const MAX_POINT = 100_000;

function memberLabel(m: AgentMember): string {
  return m.balance == null ? m.name : `${m.name}（${m.balance} 分）`;
}

/** 给未匹配姓名找 3 个最接近的候选，用于“你是不是说…” */
export function suggestMembers(raw: string, members: AgentMember[], limit = 3): AgentMember[] {
  const q = normalizeName(raw);
  if (!q) return [];
  return members
    .map((m) => {
      const n = normalizeName(m.name);
      const contains = n.includes(q) || q.includes(n) ? 0.7 : 0;
      const distance = editDistance(q, n);
      const ratio = 1 - distance / Math.max(q.length, n.length, 1);
      return { m, score: Math.max(contains, ratio) };
    })
    .filter((x) => x.score >= 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.m);
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (a.length > 30 || b.length > 30) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function clarify(question: string, options: { label: string; value: string; id?: string }[] = []): AgentDraft {
  const plan: ClarifyPlan = {
    kind: "clarify",
    question,
    options: options.map((o, i) => ({ id: o.id ?? `opt_${i}`, label: o.label, value: o.value })),
  };
  return { reply: question, plan, engine: "local-rules", confidence: 0.35 };
}

export interface RequestedPoint {
  name: string;
  point: number;
  /** 该成员独立的备注（多人备注不同时使用） */
  note?: string;
  confidence?: number;
}

export interface PointPlanOptions {
  note?: string;
  templateName?: string;
  slotName?: string;
  instruction?: string;
  engine?: AgentDraft["engine"];
}

/**
 * 把「姓名 + 分值」原始请求变成可确认的积分方案。
 * 任何不确定（找不到人/重名/无权限/分值非法）都返回 clarify 或说明，绝不猜着执行。
 */
export function buildPointPlan(ctx: AgentContext, requested: RequestedPoint[], opts: PointPlanOptions = {}): AgentDraft {
  const engine = opts.engine ?? "local-rules";
  if (!ctx.canExecPoint) {
    const nav = findRouteByPath(ctx, "/quick-points");
    return {
      reply: "你在当前组织没有「快速发分」权限，不能直接调整积分。可以联系组织管理员，或让我带你看看其他功能。",
      plan: nav ? { kind: "navigate", path: nav.path, label: nav.label, reason: "需要发分权限" } : undefined,
      engine,
      confidence: 0.9,
    };
  }

  if (!requested.length) {
    return clarify("要调整谁的积分？请告诉我成员姓名和分值，例如「给张三加 5 分」。");
  }

  // key = 成员 + 独立备注：同一成员若两条备注不同，应拆成两条流水，不能合并
  const seen = new Map<string, PointEntry>();
  const warnings: string[] = [];
  const unresolved: { raw: string; point: number; confidence: number }[] = [];

  for (const item of requested) {
    const name = String(item.name ?? "").trim();
    if (!name) continue;
    const point = Number(item.point);
    if (!Number.isFinite(point) || !Number.isInteger(point)) {
      return clarify(`「${name}」的分值「${item.point}」不是整数，请给出整数分值（例如 +5 或 -2）。`);
    }
    if (Math.abs(point) > MAX_POINT) return clarify(`分值 ${point} 超出单次可调整范围（±${MAX_POINT}）。`);

    const entryNote = String(item.note ?? "").trim().slice(0, 200) || undefined;
    if (isSelfAlias(name) && ctx.self) {
      addEntry(seen, { memberId: ctx.self.id, memberName: ctx.self.name, point, note: entryNote, confidence: 1 });
      continue;
    }

    const match = resolveMember(name, ctx.members);
    if (match.status === "ok" && match.member) {
      addEntry(seen, {
        memberId: match.member.id,
        memberName: match.member.name,
        point,
        note: entryNote,
        confidence: match.candidates[0]?.score ?? item.confidence ?? 1,
      });
      continue;
    }
    if (match.status === "ambiguous") {
      const choices = match.candidates.slice(0, 5).map((c) => ({
        id: c.member.id,
        label: memberLabel(c.member),
        value: `${ctx.self?.name === c.member.name ? "我自己" : c.member.name}${formatPointVerb(point)}${Math.abs(point)}分`,
      }));
      return clarify(`「${name}」匹配到多位成员，请选择具体是哪一位：`, choices);
    }
    unresolved.push({ raw: name, point, confidence: item.confidence ?? 0.5 });
  }

  if (unresolved.length) {
    const first = unresolved[0];
    const suggestions = suggestMembers(first.raw, ctx.members);
    const pointText = `${formatPointVerb(first.point)}${Math.abs(first.point)}分`;
    if (!suggestions.length) {
      return clarify(
        `没有在当前组织找到成员「${first.raw}」。请检查姓名，或先在「成员管理」中添加该成员。`
      );
    }
    return clarify(
      `没有找到「${first.raw}」，你是不是指下面某位成员？`,
      suggestions.map((m) => ({
        id: m.id,
        label: memberLabel(m),
        value: `给${m.name}${pointText}`,
      }))
    );
  }

  const entries = [...seen.values()];
  if (!entries.length) return clarify("我没有识别出要调整的成员，请再说一次，例如「给张三加 5 分」。");

  const total = entries.reduce((s, e) => s + e.point, 0);
  if (entries.some((e) => e.point === 0)) warnings.push("有 0 分记录：只写流水，不改变余额。");

  let template: { id: string; name: string; point: number } | null = null;
  if (opts.templateName) {
    const tpl = ctx.templates.find((t) => sameName(t.name, opts.templateName!));
    if (tpl) {
      template = { id: tpl.id, name: tpl.name, point: tpl.point };
      const fixed = tpl.minPoint == null && tpl.maxPoint == null;
      const lo = Math.min(tpl.minPoint ?? -MAX_POINT, tpl.maxPoint ?? MAX_POINT);
      const hi = Math.max(tpl.minPoint ?? -MAX_POINT, tpl.maxPoint ?? MAX_POINT);
      for (const e of entries) {
        if (e.point === 0) continue;
        const bad = fixed ? e.point !== tpl.point : e.point < lo || e.point > hi;
        if (bad) {
          return clarify(
            fixed
              ? `模板「${tpl.name}」是固定 ${tpl.point} 分，与 ${formatSignedPoint(e.point)} 不一致。`
              : `模板「${tpl.name}」允许的分值范围是 ${lo} ~ ${hi}，与 ${formatSignedPoint(e.point)} 不一致。`
          );
        }
      }
    } else {
      warnings.push(`没有找到积分模板「${opts.templateName}」，本次将按自定义分值发放。`);
    }
  }

  let slot: { id: string; name: string } | null = null;
  if (opts.slotName) {
    const found = ctx.slots.find((s) => sameName(s.name, opts.slotName!));
    if (found) slot = { id: found.id, name: found.name };
    else warnings.push(`没有找到时段「${opts.slotName}」，本次不关联时段。`);
  }

  let note = opts.note?.trim().slice(0, 200) || undefined;

  // 备注归一化（模型经常把同一条备注同时写进顶层和 entries）：
  // - 单成员：统一提升为顶层 note（结构简单、卡片只显示一行）
  // - 多成员且备注完全相同：同样提升为顶层 note
  // - 多成员且备注各不相同：保留各自的 entries[].note（独立备注）
  if (entries.length === 1) {
    const only = entries[0].note;
    if (only) {
      if (!note) note = only;
      delete entries[0].note;
    }
  } else if (entries.length > 1) {
    const notes = entries.map((e) => e.note);
    if (notes.every((n) => !!n && n === notes[0])) {
      if (!note) note = notes[0];
      for (const e of entries) delete e.note;
    }
  }
  if (note) {
    for (const e of entries) if (e.note === note) delete e.note;
    if (entries.length > 0 && entries.every((e) => !!e.note)) note = undefined;
  }
  const plan: AgentPlan = {
    kind: "point.adjust",
    entries,
    ...(note && { note }),
    ...(template && { template }),
    ...(slot && { slot }),
    instruction: opts.instruction ?? "",
  };

  const actionWord = total >= 0 ? "发放" : "扣除";
  const reply =
    entries.length === 1
      ? `准备为「${entries[0].memberName}」${actionWord} ${Math.abs(entries[0].point)} 分。请核对后确认执行。`
      : `准备为 ${entries.length} 位成员调整积分，合计 ${formatSignedPoint(total)} 分。请核对后确认执行。`;

  return {
    reply,
    plan,
    engine,
    confidence: Math.min(...entries.map((e) => e.confidence ?? 1)),
    warning: warnings.length ? warnings.join("；") : undefined,
    memory: entries.length === 1 ? { memberName: entries[0].memberName, memberId: entries[0].memberId } : undefined,
  };
}

function addEntry(map: Map<string, PointEntry>, entry: PointEntry) {
  const key = `${entry.memberId}\u0000${entry.note ?? ""}`;
  const prev = map.get(key);
  if (prev) {
    prev.point += entry.point;
    prev.confidence = Math.min(prev.confidence ?? 1, entry.confidence ?? 1);
  } else {
    map.set(key, { ...entry });
  }
}

export function isSelfAlias(name: string): boolean {
  const n = normalizeName(name);
  return ["我", "自己", "本人", "我自己", "俺"].includes(n);
}

function sameName(a: string, b: string): boolean {
  const na = normalizeName(a);
  const nb = normalizeName(b);
  return na === nb || na.includes(nb) || nb.includes(na);
}

function formatPointVerb(point: number): string {
  return point >= 0 ? "加" : "扣";
}

function findRouteByPath(ctx: AgentContext, path: string) {
  return allowedRoutes(ctx).find((r) => r.path === path);
}

export interface SchedulePlanOptions {
  title: string;
  targetType?: "done" | "failed";
  slotName?: string;
  note?: string;
  point?: number;
  instruction?: string;
  engine?: AgentDraft["engine"];
}

/** 把「完成某个日程」解析成可确认的提交方案 */
/** 是否具备「上班代打卡」资格（与后端 clock 路由一致：owner/super、代打权限、考勤管理） */
export function canProxyClock(ctx: AgentContext): boolean {
  return (
    ctx.isOwner ||
    ctx.isOwnerAnywhere ||
    ctx.perms.includes("member.attendance.proxy") ||
    ctx.perms.includes("org.attendance.manage")
  );
}

export interface AttendanceClockOptions {
  action: "in" | "out";
  /** 打卡日期 YYYY-MM-DD；不填 = 今天 */
  date?: string;
  slotName?: string;
  note?: string;
  instruction?: string;
  engine?: AgentDraft["engine"];
}

/**
 * 代打卡方案（系统内置考勤功能）。
 * 只代他人；本人打卡必须去打卡页手动完成（可能需要验证码/定位），助手不绕过。
 */
export function buildAttendanceClockPlan(
  ctx: AgentContext,
  requested: { name: string; confidence?: number }[],
  opts: AttendanceClockOptions
): AgentDraft {
  const engine = opts.engine ?? "local-rules";
  if (!canProxyClock(ctx)) {
    return {
      reply: "你在当前组织没有「上班代打卡」权限，不能代他人打卡。可以让有考勤管理权限的同学操作。",
      engine,
      confidence: 0.9,
    };
  }
  if (!requested.length) return clarify("要给谁打卡？请告诉我成员姓名，例如「给张三代打卡上班」。");

  const seen = new Map<string, { memberId: string; memberName: string; confidence: number }>();
  const unresolved: string[] = [];
  for (const item of requested) {
    const name = String(item.name ?? "").trim();
    if (!name) continue;
    if (isSelfAlias(name)) {
      return {
        reply: "自己的打卡要在「上班打卡」页手动完成（可能要验证码/定位），助手只代其他成员打卡。",
        engine,
        confidence: 0.95,
      };
    }
    const match = resolveMember(name, ctx.members);
    if (match.status === "ok" && match.member) {
      seen.set(match.member.id, {
        memberId: match.member.id,
        memberName: match.member.name,
        confidence: match.candidates[0]?.score ?? item.confidence ?? 1,
      });
      continue;
    }
    if (match.status === "ambiguous") {
      return clarify(
        `「${name}」匹配到多位成员，请选择具体是哪一位：`,
        match.candidates.slice(0, 5).map((c) => ({
          id: c.member.id,
          label: memberLabel(c.member),
          value: `给${c.member.name}代打卡`,
        }))
      );
    }
    unresolved.push(name);
  }

  if (unresolved.length) {
    const first = unresolved[0];
    const suggestions = suggestMembers(first, ctx.members);
    if (!suggestions.length) return clarify(`没有在当前组织找到成员「${first}」。请检查姓名。`);
    return clarify(
      `没有找到「${first}」，你是不是指下面某位成员？`,
      suggestions.map((m) => ({ id: m.id, label: memberLabel(m), value: `给${m.name}代打卡` }))
    );
  }

  const entries = [...seen.values()];
  if (!entries.length) return clarify("我没有识别出要打卡的成员，请再说一次。");

  let slot: { id: string; name: string } | null = null;
  if (opts.slotName) {
    const found = ctx.slots.find((s) => sameName(s.name, opts.slotName!));
    if (found) slot = { id: found.id, name: found.name };
  }
  const note = opts.note?.trim().slice(0, 200) || undefined;
  const actionText = opts.action === "in" ? "上班" : "下班";
  const plan: AgentPlan = {
    kind: "attendance.clock",
    action: opts.action,
    entries: entries.map(({ memberId, memberName }) => ({ memberId, memberName })),
    ...(opts.date && { date: opts.date }),
    ...(slot && { slot }),
    ...(note && { note }),
    instruction: opts.instruction ?? "",
  };
  const when = opts.date ? `（${opts.date}）` : "（今天）";
  const reply =
    entries.length === 1
      ? `准备给「${entries[0].memberName}」代打卡${actionText}${when}。确认后才会提交。`
      : `准备给 ${entries.length} 位成员代打卡${actionText}${when}。确认后才会提交。`;
  return {
    reply,
    plan,
    engine,
    confidence: Math.min(...entries.map((e) => e.confidence)),
    memory: entries.length === 1 ? { memberName: entries[0].memberName, memberId: entries[0].memberId } : undefined,
  };
}

export function buildSchedulePlan(ctx: AgentContext, opts: SchedulePlanOptions): AgentDraft {
  const engine = opts.engine ?? "local-rules";
  if (!ctx.canSubmitSchedule) {
    return {
      reply: "你在当前组织没有提交日程申请的权限。",
      engine,
      confidence: 0.9,
    };
  }
  const title = normalizeText(opts.title);
  if (!title) return clarify("要提交哪个日程？请告诉我日程标题。");

  const matches = matchSchedules(title, ctx.schedules).filter((s) => s.status === "pending");
  if (!matches.length) {
    if (!ctx.schedulesLoaded) return clarify("日程还在加载，请稍后再试。");
    const pending = ctx.schedules.filter((s) => s.status === "pending");
    if (!pending.length) return { reply: "你当前没有待处理的日程。", engine, confidence: 0.9 };
    return clarify(
      `没有找到标题包含「${title}」的待处理日程。当前待处理日程有：`,
      pending.slice(0, 5).map((s) => ({
        id: s.id,
        label: s.title,
        value: `完成「${s.title}」日程`,
      }))
    );
  }
  if (matches.length > 1) {
    return clarify(
      `「${title}」匹配到多个日程，请选择：`,
      matches.slice(0, 5).map((s) => ({
        id: s.id,
        label: s.title,
        value: `完成「${s.title}」日程`,
      }))
    );
  }

  const target = matches[0];
  const targetType = opts.targetType === "failed" ? "failed" : "done";
  const usableSlots = (target.slots ?? []).filter((s) => !s.rewardIssuedAt && !s.punishIssuedAt);
  let slot: { id: string; name: string } | null = null;
  const warnings: string[] = [];
  if (opts.slotName) {
    const found = usableSlots.find((s) => sameName(s.timeSlot?.name ?? "", opts.slotName!));
    if (found) slot = { id: found.id, name: found.timeSlot?.name ?? "" };
    else warnings.push(`没有找到可提交的时段「${opts.slotName}」。`);
  }
  if (!slot && usableSlots.length >= 1) {
    slot = { id: usableSlots[0].id, name: usableSlots[0].timeSlot?.name ?? "" };
    if (usableSlots.length > 1) warnings.push(`日程有多个时段，已默认选择「${slot.name}」，请核对。`);
  }
  if (!slot && usableSlots.length > 1) {
    return clarify(
      `日程「${target.title}」有多个时段，请选择要提交的时段：`,
      usableSlots.slice(0, 6).map((s) => ({
        id: s.id,
        label: s.timeSlot?.name ?? "未命名时段",
        value: `把「${target.title}」日程提交为${targetType === "done" ? "完成" : "失败"}，时段「${s.timeSlot?.name ?? ""}」`,
      }))
    );
  }
  if (!slot && usableSlots.length === 0 && (target.slots?.length ?? 0) > 0) {
    return { reply: `日程「${target.title}」的时段都已发放或不可提交。`, engine, confidence: 0.9 };
  }

  const point = opts.point == null ? undefined : Number(opts.point);
  if (point != null && (!Number.isFinite(point) || !Number.isInteger(point))) {
    return clarify(`分值「${opts.point}」不是整数，请重新给出整数分值。`);
  }

  const plan: AgentPlan = {
    kind: "schedule.submit",
    scheduleId: target.id,
    scheduleTitle: target.title,
    targetType,
    ...(slot && { slot }),
    ...(opts.note?.trim() && { note: opts.note.trim().slice(0, 300) }),
    ...(point != null && { point }),
    instruction: opts.instruction ?? "",
  };

  return {
    reply: `准备把日程「${target.title}」提交为${targetType === "done" ? "完成" : "失败"}${slot ? `（时段：${slot.name}）` : ""}。请确认后执行。`,
    plan,
    engine,
    confidence: 0.85,
    warning: warnings.length ? warnings.join("；") : undefined,
  };
}

function matchSchedules(title: string, schedules: AgentScheduleLite[]): AgentScheduleLite[] {
  const q = normalizeName(title);
  if (!q) return [];
  const scored = schedules
    .map((s) => {
      const n = normalizeName(s.title);
      if (n === q) return { s, score: 1 };
      if (n.includes(q) || q.includes(n)) return { s, score: 0.9 };
      const d = editDistance(q, n);
      const ratio = 1 - d / Math.max(q.length, n.length, 1);
      return { s, score: ratio >= 0.6 ? ratio : 0 };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  const top = scored[0].score;
  return scored.filter((x) => x.score >= top - 0.1).map((x) => x.s);
}

/** 把“打扫卫生和迎新晚会布置”“A、B”拆成多个日程标题；不改动普通标题 */
export function splitScheduleTitles(raw: string): string[] {
  return String(raw ?? "")
    .split(/[,，、;；]|和|与|跟|及(?!时)/)
    .map((x) => x.trim().replace(/^[「"'“”‘’\s]+|[」"'“”‘’\s]+$/g, ""))
    .filter(Boolean);
}

/** 批量提交多个日程（完成/失败）；每个日程单独校验时段 */
export function buildScheduleBatchPlan(
  ctx: AgentContext,
  titles: string[],
  opts: SchedulePlanOptions = { title: "" }
): AgentDraft {
  const engine = opts.engine ?? "local-rules";
  if (!ctx.canSubmitSchedule) {
    return { reply: "你在当前组织没有提交日程申请的权限。", engine, confidence: 0.9 };
  }
  if (!ctx.schedulesLoaded) return clarify("日程还在加载，请稍后再试。");

  const pending = ctx.schedules.filter((s) => s.status === "pending");
  if (!pending.length) return { reply: "你当前没有待处理的日程。", engine, confidence: 0.9 };

  const split = titles.flatMap(splitScheduleTitles).filter(Boolean);
  const allWanted = split.some((t) => /^(所有|全部|所有待办|全部待办|今天所有|今天全部|全部日程|所有日程)$/.test(t)) ||
    /所有|全部/.test(split.join(""));
  const wanted = allWanted ? pending.map((s) => s.title) : split;
  if (!wanted.length) return clarify("要提交哪些日程？请告诉我日程标题。");

  const items: ScheduleBatchPlan["items"] = [];
  const seen = new Set<string>();
  const batchWarnings: string[] = [];
  for (const rawTitle of wanted) {
    const matches = matchSchedules(rawTitle, pending);
    if (!matches.length) {
      const suggestions = pending.slice(0, 6).map((s) => ({ id: s.id, label: s.title, value: `完成「${s.title}」日程` }));
      return clarify(`没有找到标题包含「${rawTitle}」的待处理日程。当前待处理日程有：`, suggestions);
    }
    if (matches.length > 1) {
      return clarify(
        `「${rawTitle}」匹配到多个日程，请选择：`,
        matches.slice(0, 6).map((s) => ({ id: s.id, label: s.title, value: `完成「${s.title}」日程` }))
      );
    }
    const target = matches[0];
    if (seen.has(target.id)) continue;
    const picked = pickScheduleSlot(target, opts.slotName);
    if (!picked.ok) return picked.draft;
    if (!opts.slotName && (target.slots ?? []).filter((x) => !x.rewardIssuedAt && !x.punishIssuedAt).length > 1) {
      batchWarnings.push(`「${target.title}」有多个时段，已默认选择「${picked.slot?.name ?? ""}」`);
    }
    seen.add(target.id);
    items.push({
      scheduleId: target.id,
      scheduleTitle: target.title,
      targetType: opts.targetType === "failed" ? "failed" : "done",
      ...(picked.slot && { slot: picked.slot }),
      ...(opts.note?.trim() && { note: opts.note.trim().slice(0, 300) }),
      ...(opts.point != null && { point: opts.point }),
    });
  }
  if (!items.length) return clarify("没有可提交的日程。");
  const reply =
    items.length === 1
      ? `准备把日程「${items[0].scheduleTitle}」提交为${items[0].targetType === "done" ? "完成" : "失败"}${items[0].slot ? `（时段：${items[0].slot.name}）` : ""}。请确认后执行。`
      : `准备提交 ${items.length} 个日程：${items.map((x) => `「${x.scheduleTitle}」`).join("、")}。请核对后确认执行。`;
  return {
    reply,
    plan: {
      kind: "schedule.batchSubmit",
      items,
      instruction: opts.instruction ?? "",
    },
    engine,
    confidence: 0.85,
    warning: batchWarnings.length ? batchWarnings.join("；") : undefined,
  };
}

type SlotPick = { ok: true; slot?: { id: string; name: string } } | { ok: false; draft: AgentDraft };

function pickScheduleSlot(target: AgentScheduleLite, slotName?: string): SlotPick {
  const allSlots = target.slots ?? [];
  const usable = allSlots.filter((s) => !s.rewardIssuedAt && !s.punishIssuedAt);
  if (slotName) {
    const found = usable.find((s) => sameName(s.timeSlot?.name ?? "", slotName));
    if (found) return { ok: true, slot: { id: found.id, name: found.timeSlot?.name ?? slotName } };
    if (!usable.length && allSlots.length) {
      return { ok: false, draft: clarify(`日程「${target.title}」的时段都已发放或不可提交。`) };
    }
    return { ok: false, draft: clarify(`日程「${target.title}」没有可提交的时段「${slotName}」，请选择其他时段。`) };
  }
  if (usable.length === 1) return { ok: true, slot: { id: usable[0].id, name: usable[0].timeSlot?.name ?? "" } };
  if (usable.length > 1) {
    // 用户没有指定时段时，默认第一个并在确认卡上明确展示；用户仍可取消
    return { ok: true, slot: { id: usable[0].id, name: usable[0].timeSlot?.name ?? "" } };
  }
  if (allSlots.length) {
    return { ok: false, draft: clarify(`日程「${target.title}」的时段都已发放或不可提交。`) };
  }
  return { ok: true };
}

/** 一次查询多位成员的积分（只读，不产生写操作） */
export function buildMultiMemberQuery(members: AgentMember[], engine: AgentDraft["engine"] = "local-rules"): AgentDraft {
  if (!members.length) return clarify("想查哪位成员的积分？请告诉我姓名。");
  const lines = members.map((m) => `· ${m.name}：${m.balance ?? 0} 分`);
  return {
    reply: `查到 ${members.length} 位成员：\n${lines.join("\n")}`,
    engine,
    confidence: 0.9,
    memory: members.length === 1 ? { memberName: members[0].name, memberId: members[0].id } : undefined,
  };
}

/** 积分排行（只读） */
export function buildRankingQuery(ctx: AgentContext, limit = 5, engine: AgentDraft["engine"] = "local-rules"): AgentDraft {
  if (!ctx.membersComplete) return { reply: "成员列表还没有完整加载，暂时无法生成准确排行。请稍后再试。", engine, confidence: 0.5 };
  const n = Math.max(1, Math.min(20, Math.floor(Number(limit) || 5)));
  const sorted = [...ctx.members].sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0)).slice(0, n);
  if (!sorted.length) return { reply: "当前组织还没有成员积分数据。", engine, confidence: 0.9 };
  const lines = sorted.map((m, i) => `${i + 1}. ${m.name} ${m.balance ?? 0} 分`);
  return {
    reply: `积分前 ${sorted.length} 名：\n${lines.join("\n")}`,
    engine,
    confidence: 0.9,
  };
}

/** 两位成员积分对比（只读） */
export function buildCompareQuery(a: AgentMember, b: AgentMember, engine: AgentDraft["engine"] = "local-rules"): AgentDraft {
  const av = a.balance ?? 0;
  const bv = b.balance ?? 0;
  const diff = av - bv;
  const word = diff === 0 ? "一样" : diff > 0 ? `多 ${diff} 分` : `少 ${Math.abs(diff)} 分`;
  return {
    reply: `${a.name} ${av} 分，${b.name} ${bv} 分；${a.name}比${b.name}${word}。`,
    engine,
    confidence: 0.9,
  };
}

/** 我的积分是否达到某个阈值（只读） */
export function buildThresholdQuery(ctx: AgentContext, threshold: number, engine: AgentDraft["engine"] = "local-rules"): AgentDraft {
  if (!Number.isFinite(threshold) || threshold < 0) return clarify("想比较多少分？请给出一个非负整数。");
  if (!ctx.self) return { reply: "你在这个组织还没有绑定成员档案，暂时没有个人积分。", engine, confidence: 0.9 };
  const balance = ctx.self.balance;
  const ok = balance >= threshold;
  return {
    reply: ok
      ? `你当前 ${balance} 分，已经够了 ${threshold} 分。`
      : `你当前 ${balance} 分，还差 ${threshold - balance} 分才到 ${threshold} 分。`,
    engine,
    confidence: 0.95,
  };
}

/** 导航建议：只返回白名单内、当前有权限的页面 */
export function buildNavigatePlan(ctx: AgentContext, raw: string, engine: AgentDraft["engine"] = "local-rules"): AgentDraft {
  const route = resolveRoute(raw, ctx);
  if (!route) {
    const list = allowedRoutes(ctx)
      .slice(0, 8)
      .map((r) => `「${r.label}」`)
      .join("、");
    return {
      reply: `没有找到这个页面。我现在可以帮你打开：${list}。`,
      engine,
      confidence: 0.5,
    };
  }
  return {
    reply: `可以打开「${route.label}」。`,
    plan: { kind: "navigate", path: route.path, label: route.label },
    engine,
    confidence: 0.9,
  };
}

/** 只读查询：使用本机上下文即时回答，不产生写操作 */
export function buildQueryPlan(
  ctx: AgentContext,
  query: "my_points" | "member_points" | "my_schedules",
  member?: AgentMember,
  engine: AgentDraft["engine"] = "local-rules"
): AgentDraft {
  if (query === "my_points") {
    if (!ctx.self) {
      return { reply: "你在这个组织还没有绑定成员档案，暂时没有个人积分。", engine, confidence: 0.9 };
    }
    return {
      reply: `你当前余额 ${ctx.self.balance} 分，累计 ${ctx.self.logCount} 条流水，还有 ${ctx.self.pendingSchedules} 个待处理日程。`,
      engine,
      confidence: 0.95,
      memory: { memberName: ctx.self.name, memberId: ctx.self.id },
    };
  }
  if (query === "member_points") {
    if (!member) return clarify("想查哪位成员的积分？请告诉我姓名。");
    return {
      reply: `${member.name} 当前余额 ${member.balance ?? 0} 分。`,
      engine,
      confidence: 0.9,
      memory: { memberName: member.name, memberId: member.id },
    };
  }
  const pending = ctx.schedules.filter((s) => s.status === "pending");
  if (!ctx.schedulesLoaded) return { reply: "日程还在加载，请稍后再试。", engine, confidence: 0.5 };
  if (!pending.length) return { reply: "你当前没有待处理的日程。", engine, confidence: 0.95 };
  const lines = pending.slice(0, 5).map((s) => `· ${s.title}${s.slots?.length ? `（${s.slots.length} 个时段）` : ""}`);
  return {
    reply: `你有 ${pending.length} 个待处理日程：\n${lines.join("\n")}${pending.length > 5 ? "\n…" : ""}`,
    engine,
    confidence: 0.9,
  };
}

export function buildHelp(ctx: AgentContext): AgentDraft {
  const canPoint = ctx.canExecPoint;
  const canSchedule = ctx.canSubmitSchedule;
  const parts = [
    canPoint ? "· 加/扣积分：给张三加 5 分、张三加 5 分李四扣 2 分" : null,
    canSchedule ? "· 提交日程：把「打扫卫生」提交完成" : null,
    "· 查积分：我还有多少分 / 张三有多少分",
    "· 查日程：我今天有什么待办",
    "· 打开页面：打开快速发分 / 去积分流水",
    "· 图片：拍一张签到表或积分表，我会在本机识别姓名和分值",
    "所有写操作都会先给你确认卡片，确认后才会执行。",
  ].filter(Boolean);
  return {
    reply: `我可以帮你快速完成这些操作：\n${parts.join("\n")}`,
    engine: "local-rules",
    confidence: 1,
  };
}

export function buildUnknown(ctx: AgentContext, input: string): AgentDraft {
  const examples = [
    ctx.canExecPoint ? "「给张三加 5 分」" : null,
    "「我还有多少分」",
    ctx.canSubmitSchedule ? "「把打扫卫生提交完成」" : null,
    "「打开快速发分」",
  ].filter(Boolean);
  return {
    reply: `我还没理解「${input.slice(0, 40)}」。可以试试：${examples.join("、")}。也可以发一张签到表/积分表图片，我在本机识别。`,
    engine: "local-rules",
    confidence: 0.2,
  };
}
