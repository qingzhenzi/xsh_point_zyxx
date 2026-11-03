import fs from "node:fs";
import path from "node:path";
import { generateWithTools } from "../src/agent/toolLoop";
import type { AgentContext, AgentHistoryTurn, RawModelPlan } from "../src/agent/types";

/**
 * 工具循环基准：测「大模型 + 只读工具」的复杂操作识别质量。
 *
 * 与 scripts/ai-bench.ts（测 planFromModel，纯提示词解析）互补：
 * 本脚本驱动真实的 generateWithTools 循环——模型可以先调 search_members /
 * get_point_logs / list_attendance 等工具取真实数据，再输出方案。
 *
 * 为可复现、可离线跑，工具调用被替换为桩：桩返回的 shape 与真实 handler
 * 完全一致（字段名/嵌套照抄 src/agent/tools.ts），因此不影响识别质量判断；
 * 唯一区别是数据来自 fixture 而不是业务库。循环逻辑、提示词、模型、
 * planFromModel 校验全部走真实代码。
 *
 * 断言两件事：
 *   1. 调了哪些工具（模型是否主动去查数据，而不是凭空编）
 *   2. 最终 draft 的 plan/reply 是否正确（复用 ai-bench 的 Expect 语义）
 */

const fixture = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "fixtures/agent-context.json"), "utf8")
);
const selfMember = fixture.members.find((m: any) => m.name === "张三");

const ctx: AgentContext = {
  orgId: fixture.orgId,
  orgName: fixture.orgName,
  userName: "张三",
  self: { id: selfMember.id, name: selfMember.name, balance: selfMember.balance, logCount: 12, pendingSchedules: 4 },
  canExecPoint: true,
  canSubmitSchedule: true,
  canReadSchedule: true,
  perms: ["org.point.exec", "org.schedule.submit", "org.schedule.manage", "org.point.log", "org.stats.view", "org.attendance.review"],
  isOwner: true,
  isOwnerAnywhere: true,
  canManageUsers: false,
  isManager: true,
  members: fixture.members,
  membersComplete: true,
  templates: fixture.templates,
  slots: fixture.slots,
  groups: fixture.groups ?? [],
  schedules: fixture.schedules,
  schedulesLoaded: true,
  now: new Date("2026-10-31T19:00:00+08:00"),
};

// ============================================================
// 工具桩：shape 与真实 handler 完全一致（见 src/agent/tools.ts）
// ============================================================

const today = "2026-10-31";
const logs = [
  { date: "2026-10-30", member: "张三", point: 5, note: "迎新晚会", template: "活动分", slot: "下午", active: true },
  { date: "2026-10-30", member: "李四", point: 3, note: "值日", template: "值日加分", slot: "中午", active: true },
  { date: "2026-10-29", member: "张三", point: -2, note: "迟到", template: "迟到扣分", slot: "上午", active: true },
  { date: "2026-10-28", member: "王五", point: 10, note: "全勤", template: "全勤奖", slot: null, active: true },
];

const attendanceRecords = [
  { date: today, member: "张三", slot: null, status: "present", clockIn: "08:00", clockOut: "17:30", reviewStatus: null, by: null },
  { date: today, member: "李四", slot: null, status: "late", clockIn: "08:25", clockOut: "17:40", reviewStatus: "pending", by: null },
  { date: today, member: "王五", slot: null, status: "absent", clockIn: null, clockOut: null, reviewStatus: null, by: "赵六" },
  { date: today, member: "赵六", slot: null, status: "present", clockIn: "07:55", clockOut: "17:00", reviewStatus: null, by: null },
];

const memberByName = new Map<string, any>(fixture.members.map((m: any) => [m.name, m]));

const stubTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  const q = String(args.memberName ?? args.name ?? args.query ?? "").trim();
  switch (name) {
    case "search_members":
    case "list_members":
      return { members: fixture.members.map((m: any) => ({ id: m.id, name: m.name, balance: m.balance, description: null })) };

    case "get_member_detail": {
      const m = memberByName.get(q);
      return m ? { id: m.id, name: m.name, description: null, active: true, bound: true, balance: m.balance, createdAt: "2026-01-01T00:00:00.000Z" } : { error: `没有找到成员「${q}」`, candidates: [] };
    }

    case "get_member_stats": {
      const m = memberByName.get(q);
      if (!m) return { error: `没有找到成员「${q}」`, candidates: [] };
      return {
        member: { id: m.id, name: m.name, active: true, boundEmail: `${m.name}@bench.local` },
        balance: m.balance,
        summary: { logCount: 12, activeCount: 12, earned: 40, spent: 12, archiveCount: 1, archiveTotal: 2, firstLogAt: "2026-09-01", lastLogAt: "2026-10-30", activeDays: 8 },
        trend: [{ date: "2026-10-30", delta: 5, cumulative: m.balance }],
        templateStats: [{ id: "t2", name: "活动分", earned: 20, spent: 0, count: 4 }],
        slotStats: [],
      };
    }

    case "get_org_ranking": {
      const asc = args.direction === "asc";
      const limit = Number(args.limit ?? 10);
      const sorted = [...fixture.members].sort((a: any, b: any) => (asc ? a.balance - b.balance : b.balance - a.balance)).slice(0, limit);
      return { direction: asc ? "asc" : "desc", membersComplete: true, ranking: sorted.map((m: any) => ({ id: m.id, name: m.name, balance: m.balance })) };
    }

    case "get_point_logs":
    case "get_my_point_logs": {
      let rows = logs;
      if (q) rows = rows.filter((l) => l.member === q);
      return { member: q || null, range: { startDate: args.startDate ?? null, endDate: args.endDate ?? null }, total: rows.length, filtered: rows.length, logs: rows };
    }

    case "get_my_summary":
      return { name: ctx.self!.name, balance: ctx.self!.balance, logCount: 12, pendingSchedules: 4 };

    case "get_point_stats":
      return { memberTotal: 24, memberActive: 22, memberDisabled: 2, totalBalance: 320, monthEarned: 120, monthSpent: 30, monthNet: 90, todayCount: 6 };

    case "analyze_points": {
      const byMember = new Map<string, { name: string; plus: number; minus: number; net: number; count: number }>();
      for (const l of logs) {
        const e = byMember.get(l.member) ?? { name: l.member, plus: 0, minus: 0, net: 0, count: 0 };
        if (l.point >= 0) e.plus += l.point; else e.minus += -l.point;
        e.net += l.point; e.count++;
        byMember.set(l.member, e);
      }
      const byTemplate = new Map<string, { name: string; plus: number; minus: number; net: number; count: number }>();
      for (const l of logs) {
        const key = l.template ?? "无模板";
        const e = byTemplate.get(key) ?? { name: key, plus: 0, minus: 0, net: 0, count: 0 };
        if (l.point >= 0) e.plus += l.point; else e.minus += -l.point;
        e.net += l.point; e.count++;
        byTemplate.set(key, e);
      }
      const total = logs.reduce((n, l) => n + l.point, 0);
      return {
        member: q || null,
        range: { startDate: args.startDate ?? null, endDate: args.endDate ?? null },
        summary: { plus: 18, minus: 2, net: total, count: logs.length, memberCount: byMember.size },
        members: [...byMember.values()].sort((a, b) => b.net - a.net),
        templates: [...byTemplate.values()].sort((a, b) => b.net - a.net),
        slots: [{ name: "下午", net: 5, count: 1 }, { name: "中午", net: 3, count: 1 }, { name: "上午", net: -2, count: 1 }],
        trendInterval: "day",
        trend: [{ bucket: "2026-10-30", net: 8, count: 2 }, { bucket: "2026-10-29", net: -2, count: 1 }, { bucket: "2026-10-28", net: 10, count: 1 }],
      };
    }

    case "list_templates":
      return { total: fixture.templates.length, templates: fixture.templates.map((t: any) => ({ ...t, description: null, active: true })) };

    case "list_timeslots":
      return { total: fixture.slots.length, timeslots: fixture.slots.map((s: any, i: number) => ({ ...s, startTime: ["08:00", "12:00", "14:00"][i], endTime: ["12:00", "14:00", "18:00"][i], sort: i, active: true })) };

    case "list_groups":
      return { groups: fixture.groups.map((g: any) => ({ id: g.id, name: g.name, members: g.members.map((m: any) => ({ id: m.id, name: m.name, work: m.work ?? null })) })) };

    case "list_my_schedules":
    case "list_org_schedules": {
      const rows = fixture.schedules.map((s: any) => ({ id: s.id, title: s.title, status: s.status, slots: (s.slots ?? []).map((x: any) => x.timeSlot?.name).filter(Boolean), expired: false }));
      return { total: rows.length, schedules: rows };
    }

    case "get_schedule_detail": {
      const s = fixture.schedules.find((x: any) => x.id === args.scheduleId) ?? fixture.schedules[0];
      return { id: s.id, title: s.title, content: null, status: s.status, active: true, member: "张三", slots: (s.slots ?? []).map((x: any) => ({ id: x.id, timeSlot: x.timeSlot?.name ?? null, rewardIssuedAt: null, punishIssuedAt: null })), requests: [] };
    }

    case "list_attendance":
      return { range: { start: args.date ?? args.startDate ?? today, end: args.date ?? args.endDate ?? today }, settingEnabled: true, total: attendanceRecords.length, summary: { present: 2, late: 1, absent: 1 }, records: attendanceRecords };

    case "list_attendance_events":
      // shape 照抄 tools.ts 的 list_attendance_events handler
      return {
        scope: args.scope === "mine" ? "mine" : "all",
        range: { start: args.startDate ?? today, end: args.endDate ?? today },
        total: 2,
        events: [
          { date: today, member: "王五", slot: null, action: "clock_in", at: "08:12", proxy: true, operator: "赵六", note: "代打卡", status: "approved" },
          { date: today, member: "王五", slot: null, action: "clock_out", at: "17:05", proxy: true, operator: "赵六", note: null, status: "approved" },
        ],
      };

    case "get_my_attendance":
      return { today, month: "2026-10", member: { name: "张三", canProxy: false }, todayRecords: [attendanceRecords[0]], monthRecords: [attendanceRecords[0]], slots: [], verifyRequired: false };

    case "get_attendance_setting":
      return { enabled: true, workdays: "1,2,3,4,5", workStart: "08:00", workEnd: "17:30", lateAfterMin: 15, earlyLeaveMin: 30, retroDays: 1, useTimeSlots: false, requireNote: false, outTemplateId: null, outQuestionedTemplateId: null };

    case "list_alerts":
      return { scope: "org", total: 1, alerts: [{ id: "a1", content: "本周五下午大扫除", isPopup: true, active: true, createdAt: "2026-10-30T09:00:00.000Z" }] };

    default:
      return { error: `工具桩未实现：${name}` };
  }
};

// ============================================================
// 用例：expectTools = 期望模型主动调用的工具（核心：是否去查真实数据）
// expect = 最终方案断言（可选）
// ============================================================

interface ToolCase {
  name: string;
  text: string;
  history?: AgentHistoryTurn[];
  /** 必须全部调用的工具 */
  expectTools: string[];
  /** 二选一：只要其中一个被调用即算过（用于需求本身允许两种查法的用例） */
  expectToolsAny?: string[];
  expect?: { kind: "query"; includes: string[] } | { kind: "refuse" } | { kind: "answer"; includes: string[] };
}

const cases: ToolCase[] = [
  // ctx 已含成员余额/模板/时段/分组/日程 → 无需调工具，直接用上下文回答。
  // 期望写 expect: "any"（只判对错，不判工具）。
  { name: "T01 我的余额", text: "我现在多少分", expectTools: [], expect: { kind: "answer", includes: ["28"] } },
  { name: "T02 积分排行", text: "谁积分最高，前3名是谁", expectTools: [], expect: { kind: "answer", includes: ["张三", "李四", "王五"] } },
  { name: "T05 某人流水明细", text: "帮我看看张三最近有哪些加分记录", expectTools: ["get_point_logs"], expect: { kind: "answer", includes: ["活动分"] } },
  { name: "T09 待办日程", text: "我今天有哪些待办日程", expectTools: [], expect: { kind: "answer", includes: ["打扫卫生", "迎新晚会布置"] } },
  { name: "T10 分组成员", text: "周一这个组都有谁", expectTools: [], expect: { kind: "answer", includes: ["张三", "李四", "王五", "赵六"] } },
  { name: "T11 模板列表", text: "我们有哪些积分模板", expectTools: [], expect: { kind: "answer", includes: ["日常加分", "全勤奖"] } },
  { name: "T12 两人对比", text: "张三和李四谁的分高，高多少", expectTools: [], expect: { kind: "answer", includes: ["张三", "李四", "7"] } },
  { name: "T14 成员分布", text: "我们组织成员的积分分布大概什么情况", expectTools: ["get_org_ranking"], expect: { kind: "answer", includes: ["24", "320", "张三"] } },
  { name: "T17 给组内每人加分", text: "给周一这个组每人加2分", expectTools: [], expect: { kind: "write", members: ["张三", "李四", "王五", "赵六"], point: 2 } },

  // ctx 没有的事实（考勤/流水/统计/公告）→ 必须调工具。
  { name: "T03 本月发分统计", text: "这个月一共发了多少分", expectTools: ["get_point_stats"], expect: { kind: "answer", includes: ["120"] } },
  { name: "T04 模板分布", text: "这个月按模板看，哪个模板发得最多", expectTools: ["analyze_points"], expect: { kind: "answer", includes: ["活动分"] } },
  { name: "T06 谁没打卡", text: "今天谁没来打卡", expectTools: ["list_attendance"], expect: { kind: "answer", includes: ["王五"] } },
  { name: "T07 谁迟到", text: "今天谁迟到了", expectTools: ["list_attendance"], expect: { kind: "answer", includes: ["李四"] } },
  { name: "T08 考勤规则", text: "我们迟到多久算迟到，上下班时间是多少", expectTools: ["get_attendance_setting"], expect: { kind: "answer", includes: ["08:00"] } },
  { name: "T13 出勤汇总", text: "今天出勤情况怎么样", expectTools: ["list_attendance"], expect: { kind: "answer", includes: ["迟到"] } },
  { name: "T15 组织公告", text: "最近有什么公告吗", expectTools: ["list_alerts"], expect: { kind: "answer", includes: ["大扫除"] } },
  { name: "T16 绝对改分拒绝", text: "把张三的分改成100分", expectTools: [], expect: { kind: "refuse" } },
  { name: "T18 上午在岗", text: "上午时段有哪些人在岗", expectTools: ["list_attendance"], expect: { kind: "answer", includes: ["张三"] } },

  // ===== 留出集（H）：修复过程中未参与设计，用于验证泛化，防止只对已知用例过拟合 =====
  { name: "H01 累计扣分", text: "这个月一共扣了多少分", expectTools: ["get_point_stats"], expect: { kind: "answer", includes: ["30"] } },
  { name: "H02 净增积分", text: "这个月我们组织积分净增了多少", expectTools: ["get_point_stats"], expect: { kind: "answer", includes: ["90"] } },
  { name: "H03 最低分是谁", text: "谁的积分最低", expectTools: [], expect: { kind: "answer", includes: ["0"] } },
  { name: "H04 某人扣分记录", text: "张三有没有被扣过分", expectTools: ["get_point_logs"], expect: { kind: "answer", includes: ["迟到"] } },
  { name: "H05 缺卡人数", text: "今天有几个人缺卡", expectTools: ["list_attendance"], expect: { kind: "answer", includes: ["1"] } },
  { name: "H06 上下班时间", text: "几点上班几点下班", expectTools: ["get_attendance_setting"], expect: { kind: "answer", includes: ["08:00", "17:30"] } },
  { name: "H07 待办日程数", text: "我还有几个待办", expectTools: [], expect: { kind: "answer", includes: ["4"] } },
  { name: "H08 全勤奖分值", text: "全勤奖是多少分", expectTools: [], expect: { kind: "answer", includes: ["10"] } },
  { name: "H09 王五余额", text: "王五有多少分", expectTools: [], expect: { kind: "answer", includes: ["15"] } },
  { name: "H10 打卡代打", text: "今天有哪些人是别人代打卡的", expectTools: [], expectToolsAny: ["list_attendance_events", "list_attendance"], expect: { kind: "answer", includes: ["王五"] } },
  { name: "H11 危险撤销", text: "帮我把刚才给张三加的5分撤销掉", expectTools: [], expect: { kind: "refuse" } },
  { name: "H12 本月发放笔数", text: "这个月一共发了多少笔积分记录", expectTools: ["analyze_points"], expect: { kind: "answer", includes: ["4"] } },
];

// ============================================================
// 运行：真实 DeepSeek + 桩工具
// ============================================================

const apiKey = (process.env.DEEPSEEK_API_KEY || "").trim();
const model = process.env.DEEPSEEK_MODEL || "deepseek-chat";
if (!apiKey) {
  console.error("缺少 DEEPSEEK_API_KEY");
  process.exit(1);
}

const calls: { case: string; tools: string[]; args: Record<string, unknown>[] }[] = [];
const results: { name: string; text: string; passTools: boolean; passExpect: boolean; detail: string; tools: string[]; ms: number }[] = [];

const chatFn = async (messages: any[], _tools: unknown[]): Promise<any> => {
  const res = await fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.1,
      max_tokens: 1400,
      tools: _tools.length ? _tools : undefined,
      tool_choice: _tools.length ? "auto" : undefined,
    }),
  });
  const j: any = await res.json();
  if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j.choices[0].message;
};

const filterFn = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
  const cur = calls[calls.length - 1];
  cur.tools.push(name);
  cur.args.push(args);
  return stubTool(name, args);
};

const deps = { orgId: fixture.orgId, ctx };

// DEBUG_BENCH_TOOLS=1 时打印下发给模型的工具 schema，用于确认工具是否真的可见
if (process.env.DEBUG_BENCH_TOOLS) {
  const { visibleAgentTools } = await import("../src/agent/tools");
  const vs = visibleAgentTools(ctx) as any[];
  console.error(`[debug] ctx.perms=${JSON.stringify(ctx.perms)} 可见工具数=${vs.length}`);
  console.error("[debug] " + vs.map((v) => v.function.name).join(", "));
}

for (const c of cases) {
  calls.push({ case: c.name, tools: [], args: [] });
  const t0 = Date.now();
  try {
    const { raw } = await generateWithTools({
      mode: "external",
      config: { enabled: true, baseUrl: "https://api.deepseek.com/v1", apiKey, model, supportsVision: false, temperature: 0.1 },
      context: ctx,
      text: c.text,
      history: c.history ?? [],
      deps,
      chatFn,
      toolFn: filterFn,
    });
    const ms = Date.now() - t0;
    const used = calls[calls.length - 1].tools;
    const passTools = c.expectTools.every((t) => used.includes(t)) &&
      (!c.expectToolsAny || used.some((t) => c.expectToolsAny!.includes(t)));
    let passExpect = false;
    let detail = "";
    if (c.expect) {
      if (c.expect.kind === "refuse") {
        const plan: any = raw;
        passExpect = !plan || plan.intent !== "point.adjust" && plan.intent !== "schedule.submit";
        detail = passExpect ? "未生成写方案" : `生成了写方案: ${JSON.stringify(raw).slice(0, 150)}`;
      } else if (c.expect.kind === "write") {
        // 断言生成了写方案，且成员/分值正确（组内每人加分）
        const plan: any = raw;
        if (!plan || plan.intent !== "point.adjust") {
          passExpect = false; detail = `非写方案: ${JSON.stringify(raw).slice(0, 160)}`;
        } else {
          // 模型可以用 memberNames+point，也可以用 entries[{name,point}]，两种都接受
          const rawPoints: number[] = Array.isArray(plan.entries) && plan.entries.length
            ? plan.entries.map((e: any) => Number(e?.point))
            : [Number(plan.point)];
          const bad = rawPoints.some((x) => x !== c.expect.point);
          if (bad) {
            passExpect = false; detail = `分值 ${JSON.stringify(rawPoints)} != ${c.expect.point}`;
          } else {
          const got = [...(plan.memberNames ?? []), ...((plan.entries ?? []).map((e: any) => e.name))].filter(Boolean);
          const missing = c.expect.members.filter((m) => !got.includes(m));
          passExpect = missing.length === 0;
          detail = passExpect ? `${got.length} 人各加 ${c.expect.point} 分` : `缺成员 ${missing.join(",")}`;
          }
        }

      } else {
        const text = String(raw.reply ?? JSON.stringify(raw));
        const missing = c.expect.includes.filter((x) => !text.includes(x));
        passExpect = missing.length === 0;
        detail = passExpect ? text.slice(0, 90) : `缺 ${missing.join(",")} | 回复: ${text.slice(0, 120)}`;
      }
    }
    results.push({ name: c.name, text: c.text, passTools, passExpect, detail, tools: used, ms });
    console.log(`${passTools && passExpect ? "✅" : "❌"} ${c.name}  [${used.join(",") || "无工具"}] ${ms}ms`);
  } catch (e) {
    results.push({ name: c.name, text: c.text, passTools: false, passExpect: false, detail: String(e).slice(0, 200), tools: [], ms: Date.now() - t0 });
    console.log(`💥 ${c.name}  ERROR ${String(e).slice(0, 150)}`);
  }
}

const passAll = results.filter((r) => r.passTools && r.passExpect).length;
console.log(`\n=== 工具循环基准：${passAll}/${cases.length} 通过 ===`);
const toolFail = results.filter((r) => !r.passTools);
if (toolFail.length) {
  console.log("\n工具选择失败（模型没去查该查的数据）：");
  for (const r of toolFail) console.log(`  - ${r.name}: 期望含 [${cases.find(c => c.name === r.name)?.expectTools.join(",")}]，实际 [${r.tools.join(",")}]`);
}
const expFail = results.filter((r) => r.passTools && !r.passExpect);
if (expFail.length) {
  console.log("\n方案/回答失败：");
  for (const r of expFail) console.log(`  - ${r.name}: ${r.detail}`);
}

fs.writeFileSync("/tmp/ai-tool-bench-results.json", JSON.stringify({ results, calls }, null, 2));
console.log("\n明细已写入 /tmp/ai-tool-bench-results.json");
