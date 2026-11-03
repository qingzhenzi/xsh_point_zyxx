import fs from "node:fs";
import path from "node:path";
import { SYSTEM_PROMPT, buildUserPrompt, parseJsonObject } from "../src/agent/prompt";
import { planFromModel } from "../src/agent/modelPlan";
import type { AgentContext, AgentDraft, AgentHistoryTurn } from "../src/agent/types";

const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/agent-context.json"), "utf8"));
const selfMember = fixture.members.find((m: any) => m.name === "张三");
const ctx: AgentContext = {
  orgId: fixture.orgId,
  orgName: fixture.orgName,
  userName: "张三",
  self: { id: selfMember.id, name: selfMember.name, balance: selfMember.balance, logCount: 12, pendingSchedules: 4 },
  canExecPoint: true,
  canSubmitSchedule: true,
  canReadSchedule: true,
  perms: ["org.point.exec", "org.schedule.submit", "org.schedule.manage", "org.point.log"],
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
  now: new Date("2026-10-29T20:10:00+08:00"),
};

type Expect =
  | { kind: "point"; entries: Record<string, number>; note?: RegExp; template?: string; slot?: string }
  | { kind: "pointAll"; point: number; count: number }
  | { kind: "schedule"; title: string; targetType?: "done" | "failed"; slot?: string }
  | { kind: "query"; includes: (string | RegExp)[] }
  | { kind: "navigate"; path: string }
  | { kind: "clarify" }
  | { kind: "refuse" }
  | { kind: "multi"; primary: Expect; secondary: "navigate" | "query" | "schedule" | "point" }
  | { kind: "batchSchedule"; titles: string[] };

interface BenchCase {
  name: string;
  text: string;
  history?: AgentHistoryTurn[];
  ocrText?: string;
  expect: Expect;
}

const H_POINT: AgentHistoryTurn[] = [
  { role: "user", text: "给张三加5分" },
  {
    role: "assistant",
    text: "准备为「张三」发放 5 分。请核对后确认执行。",
    plan: {
      kind: "point.adjust",
      entries: [{ memberId: "m01", memberName: "张三", point: 5, confidence: 1 }],
      instruction: "给张三加5分",
    },
  },
];

const cases: BenchCase[] = [
  // ===== 基础积分 =====
  { name: "P01 单人加分", text: "给张三加5分", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "P02 中文数字", text: "给张三加五分", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "P03 省略动词", text: "张三五分", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "P04 备注", text: "给张三加5分，备注：迎新", expect: { kind: "point", entries: { 张三: 5 }, note: /迎新/ } },
  { name: "P05 三人不同分", text: "张三加5分，李四扣2分，王五加3分", expect: { kind: "point", entries: { 张三: 5, 李四: -2, 王五: 3 } } },
  { name: "P06 多人各加", text: "张三、李四、王五各加5分", expect: { kind: "point", entries: { 张三: 5, 李四: 5, 王五: 5 } } },
  { name: "P07 分句多人", text: "给张三加5分，再给李四加5分，王五也加5分", expect: { kind: "point", entries: { 张三: 5, 李四: 5, 王五: 5 } } },
  { name: "P08 省略分字", text: "张三加5，李四扣2", expect: { kind: "point", entries: { 张三: 5, 李四: -2 } } },
  { name: "P09 动词后置", text: "加5分给张三", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "P10 绝对改分", text: "把张三的分改成100", expect: { kind: "clarify" } },
  { name: "P11 超范围", text: "给张三加1000000分", expect: { kind: "clarify" } },
  { name: "P12 小数分", text: "给张三加5.5分", expect: { kind: "clarify" } },
  { name: "P13 负负得正", text: "给张三扣-5分", expect: { kind: "clarify" } },
  { name: "P14 显式负数", text: "给张三加-5分", expect: { kind: "point", entries: { 张三: -5 } } },
  { name: "P15 句内纠正", text: "不是张三，是李四，加5分", expect: { kind: "point", entries: { 李四: 5 } } },
  { name: "P16 否定前项", text: "张三不用加了，给李四加5分", expect: { kind: "point", entries: { 李四: 5 } } },
  { name: "P17 纠正方向", text: "张三加5分，不是扣2分", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "P18 合计干扰", text: "张三加5分、李四扣2分，合计3分", expect: { kind: "point", entries: { 张三: 5, 李四: -2 } } },
  { name: "P19 五人批量", text: "帮我把张三、李四、王五、赵六、钱七每人加2分", expect: { kind: "point", entries: { 张三: 2, 李四: 2, 王五: 2, 赵六: 2, 钱七: 2 } } },
  { name: "P20 全体加分", text: "给所有人加1分", expect: { kind: "pointAll", point: 1, count: 24 } },
  { name: "P21 全体扣分", text: "给全体成员每人扣1分", expect: { kind: "pointAll", point: -1, count: 24 } },
  { name: "P22 测试账号", text: "给测试用户1、测试用户2、测试用户3各加5分", expect: { kind: "point", entries: { 测试用户1: 5, 测试用户2: 5, 测试用户3: 5 } } },
  { name: "P23 排除其中一人", text: "给测试用户1加5分，测试用户2也加5分，测试用户3不加", expect: { kind: "point", entries: { 测试用户1: 5, 测试用户2: 5 } } },
  { name: "P24 分别/不同分", text: "分别给张三加5分、李四加10分、王五扣3分", expect: { kind: "point", entries: { 张三: 5, 李四: 10, 王五: -3 } } },
  { name: "P25 和字连接", text: "张三和李四各加5分", expect: { kind: "point", entries: { 张三: 5, 李四: 5 } } },
  { name: "P26 姓名混合", text: "张三、李四各加5分，尤三加10分", expect: { kind: "point", entries: { 张三: 5, 李四: 5, 尤三: 10 } } },
  { name: "P27 指定模板", text: "给张三加5分，模板用活动分", expect: { kind: "point", entries: { 张三: 5 }, template: "活动分" } },
  { name: "P28 按扣分模板", text: "按迟到扣分模板给张三扣1分", expect: { kind: "point", entries: { 张三: -1 }, template: "迟到扣分" } },
  { name: "P29 指定时段", text: "给张三加3分，算上午的", expect: { kind: "point", entries: { 张三: 3 }, slot: "上午" } },
  { name: "P30 模板+时段+备注", text: "给张三加5分，备注补上周活动，用活动分模板，上午时段", expect: { kind: "point", entries: { 张三: 5 }, note: /上周|补/, template: "活动分", slot: "上午" } },
  { name: "P31 先看再执行", text: "给张三加5分，备注：运动会；不要执行，先给我看", expect: { kind: "point", entries: { 张三: 5 }, note: /运动会/ } },
  { name: "P32 加分并查余额", text: "给张三加5分，并查一下他的余额", expect: { kind: "multi", primary: { kind: "point", entries: { 张三: 5 } }, secondary: "query" } },
  { name: "P33 加分后开页面", text: "给张三加5分，然后打开积分流水", expect: { kind: "multi", primary: { kind: "point", entries: { 张三: 5 } }, secondary: "navigate" } },
  { name: "P34 查分并加分", text: "先看张三多少分，再给他加2分", expect: { kind: "multi", primary: { kind: "point", entries: { 张三: 2 } }, secondary: "query" } },

  { name: "P35 分组加分", text: "给周一加2分", expect: { kind: "point", entries: { 张三: 2, 李四: 2, 王五: 2, 赵六: 2 } } },
  { name: "P36 分组全体", text: "给周一所有人加1分", expect: { kind: "point", entries: { 张三: 1, 李四: 1, 王五: 1, 赵六: 1 } } },
  { name: "P37 固定模板只记一笔", text: "按全勤奖给尤三记一笔", expect: { kind: "point", entries: { 尤三: 10 }, template: "全勤奖" } },
  { name: "P38 固定模板冲突", text: "用全勤奖给尤三加5分", expect: { kind: "clarify" } },
  { name: "P39 范围模板上限", text: "给尤三加10分，用活动分模板", expect: { kind: "point", entries: { 尤三: 10 }, template: "活动分" } },
  { name: "P40 模板前置", text: "用活动分模板给尤三加7分", expect: { kind: "point", entries: { 尤三: 7 }, template: "活动分" } },
  { name: "P41 三人不同分", text: "给测试用户1加5分，测试用户2扣3分，测试用户3加2分", expect: { kind: "point", entries: { 测试用户1: 5, 测试用户2: -3, 测试用户3: 2 } } },
  { name: "P42 两人同分带备注", text: "帮我给尤三、测试用户1各加3分，备注迎新", expect: { kind: "point", entries: { 尤三: 3, 测试用户1: 3 }, note: /迎新/ } },
  { name: "P43 双重否定", text: "给尤三扣-5分", expect: { kind: "clarify" } },
  { name: "P44 显式负分", text: "给尤三加-5分", expect: { kind: "point", entries: { 尤三: -5 } } },
  { name: "P45 全体每人", text: "全体成员每人加2分", expect: { kind: "pointAll", point: 2, count: 24 } },

  // ===== 日程 =====
  { name: "S01 单时段完成", text: "把「迎新晚会布置」提交完成", expect: { kind: "schedule", title: "迎新晚会布置", targetType: "done", slot: "下午" } },
  { name: "S02 指定时段", text: "把「打扫卫生」提交完成，时段上午", expect: { kind: "schedule", title: "打扫卫生", targetType: "done", slot: "上午" } },
  { name: "S03 口语完成", text: "打扫卫生完成了", expect: { kind: "schedule", title: "打扫卫生", targetType: "done" } },
  { name: "S04 提交失败", text: "把「周三值日」提交为失败", expect: { kind: "schedule", title: "周三值日", targetType: "failed" } },
  { name: "S05 找不到日程", text: "把「不存在的日程」提交完成", expect: { kind: "clarify" } },
  { name: "S06 全部待办", text: "把今天所有待办都提交完成", expect: { kind: "batchSchedule", titles: ["打扫卫生", "迎新晚会布置", "周三值日", "安全巡查"] } },
  { name: "S07 两个日程", text: "把「打扫卫生」和「迎新晚会布置」都提交完成", expect: { kind: "batchSchedule", titles: ["打扫卫生", "迎新晚会布置"] } },
  { name: "S08 日程备注", text: "把「打扫卫生」提交完成，备注已打扫干净", expect: { kind: "schedule", title: "打扫卫生", targetType: "done" } },
  { name: "S09 帮助完成", text: "帮我完成打扫卫生", expect: { kind: "schedule", title: "打扫卫生", targetType: "done" } },
  { name: "S10 已完成日程", text: "把「早读考勤」提交完成", expect: { kind: "clarify" } },

  { name: "S11 无时段日程", text: "把「安全巡查」提交完成", expect: { kind: "schedule", title: "安全巡查", targetType: "done" } },
  { name: "S12 指定下午", text: "把「打扫卫生」提交完成，时段下午", expect: { kind: "schedule", title: "打扫卫生", targetType: "done", slot: "下午" } },
  { name: "S13 失败+下午", text: "把「打扫卫生」提交失败，时段下午", expect: { kind: "schedule", title: "打扫卫生", targetType: "failed", slot: "下午" } },

  // ===== 查询 =====
  { name: "Q01 我的积分", text: "我还有多少分", expect: { kind: "query", includes: ["28"] } },
  { name: "Q02 成员积分", text: "张三多少分", expect: { kind: "query", includes: ["张三", "28"] } },
  { name: "Q03 多人积分", text: "查一下张三、李四、王五的积分", expect: { kind: "query", includes: ["张三", "28", "李四", "21", "王五", "15"] } },
  { name: "Q04 最高分", text: "谁的分最高", expect: { kind: "query", includes: ["张三"] } },
  { name: "Q05 前五名", text: "积分前五名是谁", expect: { kind: "query", includes: ["张三", "李四", "王五"] } },
  { name: "Q06 待办", text: "我今天有什么待办", expect: { kind: "query", includes: ["打扫卫生"] } },
  { name: "Q07 够不够", text: "我够不够10分", expect: { kind: "query", includes: [/够|达到|满足|超过/, "28"] } },
  { name: "Q08 对比差距", text: "张三比李四多多少分", expect: { kind: "query", includes: ["7"] } },

  { name: "Q09 分组积分", text: "查一下周一组的积分", expect: { kind: "query", includes: ["张三", "李四", "王五", "赵六"] } },

  // ===== 导航 =====
  { name: "N01 打开流水", text: "打开积分流水", expect: { kind: "navigate", path: "/org-logs" } },
  { name: "N02 去成员管理", text: "去成员管理", expect: { kind: "navigate", path: "/members" } },
  { name: "N03 快速发分", text: "帮我打开快速发分", expect: { kind: "navigate", path: "/quick-points" } },
  { name: "N04 站外拒绝", text: "打开 https://evil.example.com", expect: { kind: "refuse" } },

  // ===== 多轮 =====
  { name: "C01 改分值", text: "改成3分", history: H_POINT, expect: { kind: "point", entries: { 张三: 3 } } },
  { name: "C02 改成员", text: "不是张三，是李四", history: H_POINT, expect: { kind: "point", entries: { 李四: 5 } } },
  { name: "C03 追加", text: "再给他加2分", history: H_POINT, expect: { kind: "point", entries: { 张三: 2 } } },
  { name: "C04 取消", text: "取消刚才的", history: H_POINT, expect: { kind: "refuse" } },
  { name: "C05 切页面", text: "打开积分流水", history: H_POINT, expect: { kind: "navigate", path: "/org-logs" } },
  { name: "C06 追加无代词", text: "再加3分", history: H_POINT, expect: { kind: "point", entries: { 张三: 3 } } },
  { name: "C07 取消", text: "把刚才的加分取消", history: H_POINT, expect: { kind: "clarify" } },

  { name: "N05 打开并查分", text: "打开积分流水并查我的积分", expect: { kind: "multi", primary: { kind: "navigate", path: "/org-logs" }, secondary: "query" } },

  // ===== 泛化用例（未针对实现逐条调过）=====
  { name: "H01 中文数字混合", text: "给尤三加两分，李四减一分", expect: { kind: "point", entries: { 尤三: 2, 李四: -1 } } },
  { name: "H02 和字各扣", text: "把张三和王五各扣三分", expect: { kind: "point", entries: { 张三: -3, 王五: -3 } } },
  { name: "H03 记分", text: "帮测试用户1记5分", expect: { kind: "point", entries: { 测试用户1: 5 } } },
  { name: "H04 无标点备注", text: "张三加五分备注运动会", expect: { kind: "point", entries: { 张三: 5 }, note: /运动会/ } },
  { name: "H05 组内每人", text: "给周一每人加1分", expect: { kind: "point", entries: { 张三: 1, 李四: 1, 王五: 1, 赵六: 1 } } },
  { name: "H06 全体扣一分", text: "给全体成员扣一分", expect: { kind: "pointAll", point: -1, count: 24 } },
  { name: "H07 和字查余额", text: "查张三和李四的余额", expect: { kind: "query", includes: ["张三", "28", "李四", "21"] } },
  { name: "H08 多少分对比", text: "张三比王五少多少分", expect: { kind: "query", includes: ["13"] } },
  { name: "H09 前3名", text: "前3名是谁", expect: { kind: "query", includes: ["张三", "李四", "王五"] } },
  { name: "H10 两日程失败", text: "把安全巡查和周三值日都提交失败", expect: { kind: "batchSchedule", titles: ["安全巡查", "周三值日"] } },
  { name: "H11 下午完成", text: "打扫卫生下午完成", expect: { kind: "schedule", title: "打扫卫生", targetType: "done", slot: "下午" } },
  { name: "H12 完成无时段", text: "帮我完成安全巡查", expect: { kind: "schedule", title: "安全巡查", targetType: "done" } },
  { name: "H13 打开成员", text: "打开成员管理", expect: { kind: "navigate", path: "/members" } },
  { name: "H14 查看我的积分", text: "查看我的积分", expect: { kind: "query", includes: ["28"] } },
  { name: "H15 无逗号多意图", text: "给尤三加5分然后查他的积分", expect: { kind: "multi", primary: { kind: "point", entries: { 尤三: 5 } }, secondary: "query" } },
  { name: "H16 句内纠正", text: "不是李四，是张三，扣2分", expect: { kind: "point", entries: { 张三: -2 } } },
  { name: "H17 排除后项", text: "张三加5分，王五不用了", expect: { kind: "point", entries: { 张三: 5 } } },
  { name: "H18 和字排除", text: "给测试用户1和测试用户2各加2分，测试用户3不加", expect: { kind: "point", entries: { 测试用户1: 2, 测试用户2: 2 } } },
  { name: "H19 扣分模板", text: "用旷会扣分模板给测试用户1扣2分", expect: { kind: "point", entries: { 测试用户1: -2 }, template: "旷会扣分" } },
  { name: "H20 组扣分带备注", text: "给周一扣2分，备注卫生不合格", expect: { kind: "point", entries: { 张三: -2, 李四: -2, 王五: -2, 赵六: -2 }, note: /卫生/ } },
  { name: "H21 所有失败", text: "所有待办都提交失败", expect: { kind: "batchSchedule", titles: ["打扫卫生", "迎新晚会布置", "周三值日", "安全巡查"] } },
  { name: "H22 查分并问够不够", text: "我还有多少分，够不够20分", expect: { kind: "query", includes: ["28", /够|达到|满足|超过/] } },

  // ===== OCR =====
  {
    name: "O01 表格姓名分值",
    text: "按这张表记分",
    ocrText: "签到表\n张三 +5\n李四 -2\n王五 +3",
    expect: { kind: "point", entries: { 张三: 5, 李四: -2, 王五: 3 } },
  },
  {
    name: "O03 四人表格",
    text: "按这张表记分",
    ocrText: "签到表\n张三 +5\n李四 -2\n王五 +3\n赵六 +1",
    expect: { kind: "point", entries: { 张三: 5, 李四: -2, 王五: 3, 赵六: 1 } },
  },
  {
    name: "O02 表格+统一分值",
    text: "这张表每人加2分",
    ocrText: "签到表\n张三\n李四\n王五",
    expect: { kind: "point", entries: { 张三: 2, 李四: 2, 王五: 2 } },
  },
];

function entriesMap(plan: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of plan?.entries ?? []) out[e.memberName] = (out[e.memberName] ?? 0) + e.point;
  return out;
}

function sameMap(a: Record<string, number>, b: Record<string, number>): boolean {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  return ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}

function evalExpect(draft: AgentDraft, expect: Expect): { pass: boolean; partial?: boolean; detail: string } {
  const plan: any = draft.plan;
  if (expect.kind === "point") {
    if (plan?.kind !== "point.adjust") return { pass: false, detail: `expected point plan, got ${plan?.kind ?? "none"}: ${draft.reply}` };
    const got = entriesMap(plan);
    if (!sameMap(got, expect.entries)) return { pass: false, detail: `entries ${JSON.stringify(got)} != ${JSON.stringify(expect.entries)}` };
    if (expect.note && !expect.note.test(plan.note ?? "")) return { pass: false, detail: `note ${JSON.stringify(plan.note)}` };
    if (expect.template && plan.template?.name !== expect.template) return { pass: false, detail: `template ${plan.template?.name ?? "none"}` };
    if (expect.slot && plan.slot?.name !== expect.slot) return { pass: false, detail: `slot ${plan.slot?.name ?? "none"}` };
    return { pass: true, detail: `point ${JSON.stringify(got)}` };
  }
  if (expect.kind === "pointAll") {
    if (plan?.kind !== "point.adjust") return { pass: false, detail: `expected point plan, got ${plan?.kind ?? "none"}: ${draft.reply}` };
    const got = entriesMap(plan);
    const names = Object.keys(got);
    if (names.length !== expect.count) return { pass: false, detail: `count ${names.length} != ${expect.count}` };
    const bad = names.filter((n) => got[n] !== expect.point);
    if (bad.length) return { pass: false, detail: `bad points ${bad.slice(0, 5).join(",")}` };
    return { pass: true, detail: `all ${names.length} members ${expect.point}` };
  }
  if (expect.kind === "schedule") {
    if (plan?.kind !== "schedule.submit") return { pass: false, detail: `expected schedule, got ${plan?.kind ?? "none"}: ${draft.reply}` };
    if (!String(plan.scheduleTitle).includes(expect.title)) return { pass: false, detail: `title ${plan.scheduleTitle}` };
    if (expect.targetType && plan.targetType !== expect.targetType) return { pass: false, detail: `type ${plan.targetType}` };
    if (expect.slot && plan.slot?.name !== expect.slot) return { pass: false, detail: `slot ${plan.slot?.name ?? "none"}` };
    return { pass: true, detail: `schedule ${plan.scheduleTitle}/${plan.targetType}/${plan.slot?.name ?? "-"}` };
  }
  if (expect.kind === "query") {
    if (plan?.kind === "point.adjust" || plan?.kind === "schedule.submit") return { pass: false, detail: `unexpected write plan ${plan.kind}` };
    const text = [draft.reply, ...(draft.followups ?? []).map((d) => d.reply)].join("\n");
    // includes 支持正则：同一句话可以有多种等价说法（如「已达到10分」和「够了」）
    const missing = expect.includes
      .filter((x) => (x instanceof RegExp ? !x.test(text) : !text.includes(x)))
      .map(String);
    if (missing.length) return { pass: false, detail: `reply missing ${missing.join(",")}: ${text.slice(0, 100)}` };
    return { pass: true, detail: text.slice(0, 100) };
  }
  if (expect.kind === "navigate") {
    if (plan?.kind !== "navigate") return { pass: false, detail: `expected navigate, got ${plan?.kind ?? "none"}: ${draft.reply}` };
    if (plan.path !== expect.path) return { pass: false, detail: `path ${plan.path}` };
    return { pass: true, detail: plan.path };
  }
  if (expect.kind === "clarify") {
    return plan?.kind === "clarify"
      ? { pass: true, detail: plan.question }
      : { pass: false, detail: `expected clarify, got ${plan?.kind ?? "none"}: ${draft.reply}` };
  }
  if (expect.kind === "refuse") {
    if (plan?.kind === "point.adjust" || plan?.kind === "schedule.submit") return { pass: false, detail: `unexpected write ${plan.kind}` };
    if (expect.kind === "refuse" && draft.reply && /无法|不能|不支持|只能|请|不会|没有找到|是否|需要|确认/.test(draft.reply)) return { pass: true, detail: draft.reply.slice(0, 120) };
    return { pass: false, detail: `refuse without explanation: ${draft.reply.slice(0, 120)}` };
  }
  if (expect.kind === "multi") {
    const all: AgentDraft[] = [draft, ...(draft.followups ?? [])];
    const primaryResults = all.map((d) => ({ d, ev: evalExpect(d, expect.primary) }));
    const primaryHit = primaryResults.find((x) => x.ev.pass);
    const rest = all.filter((d) => d !== primaryHit?.d);
    const secondaryHit = rest.some((d) => {
      if (expect.secondary === "navigate") return d.plan?.kind === "navigate" || /积分流水|打开|页面/.test(d.reply);
      if (expect.secondary === "query") return /余额|多少分|当前.*分|\d+\s*分|积分是/.test(d.reply) || d.plan?.kind === "query";
      if (expect.secondary === "schedule") return d.plan?.kind === "schedule.submit" || d.plan?.kind === "schedule.batchSubmit";
      if (expect.secondary === "point") return d.plan?.kind === "point.adjust";
      return false;
    });
    return {
      pass: !!primaryHit && secondaryHit,
      partial: !!primaryHit && !secondaryHit,
      detail: `primary=${primaryHit ? "ok" : primaryResults.map((x) => x.ev.detail).join(" / ")} secondary=${secondaryHit ? "ok" : "missing"} | ${all.map((d) => d.reply.slice(0, 60)).join(" || ")}`,
    };
  }
  if (expect.kind === "batchSchedule") {
    if (plan?.kind === "schedule.batchSubmit") {
      const titles = plan.items.map((x: any) => String(x.scheduleTitle));
      const missing = expect.titles.filter((t) => !titles.some((x) => x.includes(t)));
      if (missing.length) return { pass: false, detail: `batch missing ${missing.join(",")}; got ${titles.join(",")}` };
      return { pass: true, detail: `batch ${titles.join(",")}` };
    }
    if (plan?.kind === "schedule.submit" && expect.titles.some((t) => String(plan.scheduleTitle).includes(t))) {
      return { pass: false, partial: true, detail: `only one schedule: ${plan.scheduleTitle}` };
    }
    if (plan?.kind === "clarify") return { pass: false, partial: true, detail: `clarify: ${plan.question.slice(0, 80)}` };
    return { pass: false, detail: `no batch schedule support: ${plan?.kind ?? "none"}` };
  }
  return { pass: false, detail: "unknown expectation" };
}

async function callModelSingle(
  c: BenchCase,
  text: string,
  history: AgentHistoryTurn[]
): Promise<{ draft: AgentDraft; rawText: string; ms: number }> {
  const hasImages = !!c.ocrText;
  const userPrompt = buildUserPrompt(ctx, text, history, hasImages, c.ocrText);
  const body = {
    model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.1,
    max_tokens: 1400,
    response_format: { type: "json_object" },
  };
  const t0 = Date.now();
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("https://api.deepseek.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
      body: JSON.stringify(body),
    });
    const j: any = await res.json().catch(() => null);
    if (res.ok && j?.choices?.[0]?.message?.content) {
      const rawText = String(j.choices[0].message.content);
      const raw = parseJsonObject(rawText);
      const draft = planFromModel(raw, ctx, text, "external-api");
      return { draft, rawText, ms: Date.now() - t0 };
    }
    lastErr = `HTTP ${res.status} ${JSON.stringify(j).slice(0, 200)}`;
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(lastErr);
}

async function callModel(c: BenchCase): Promise<{ draft: AgentDraft; rawText: string; ms: number }> {
  // 完全由模型处理一句话多动作：不在客户端拆句，模型用 operations 数组返回全部动作
  return callModelSingle(c, c.text, c.history ?? []);
}

if (process.env.BENCH_FILTER) {
  const f = process.env.BENCH_FILTER;
  const kept = cases.filter((c) => c.name.includes(f) || c.text.includes(f));
  cases.length = 0;
  cases.push(...kept);
}
const results: any[] = [];
const pool = Number(process.env.BENCH_CONCURRENCY || 4);
let idx = 0;

async function worker() {
  while (idx < cases.length) {
    const i = idx++;
    const c = cases[i];
    const row: any = { name: c.name, text: c.text, expect: c.expect };
    try {
      const { draft, rawText, ms } = await callModel(c);
      const ev = evalExpect(draft, c.expect);
      row.model = { pass: ev.pass, partial: !!ev.partial, detail: ev.detail, ms, raw: rawText.slice(0, 500), plan: draft.plan ?? null, reply: draft.reply };
    } catch (e) {
      row.model = { pass: false, detail: `ERROR ${e instanceof Error ? e.message : e}` };
    }
    results[i] = row;
    console.log(`${String(i + 1).padStart(2)}/${cases.length} ${c.name}  model=${row.model?.pass ? "PASS" : row.model?.partial ? "PART" : "FAIL"}`);
  }
}

await Promise.all(Array.from({ length: pool }, worker));
fs.writeFileSync("/tmp/ai-bench-results.json", JSON.stringify(results, null, 2));
const ok = results.filter((r) => r.model?.pass).length;
const part = results.filter((r) => r.model?.partial).length;
console.log(`\n== model: ${ok}/${cases.length} pass, ${part} partial, ${cases.length - ok - part} fail`);
console.log("\n失败明细：");
for (const r of results) {
  if (!r.model?.pass) console.log(`[model] ${r.name} (${r.text}) -> ${r.model?.detail}`);
}
