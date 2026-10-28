import type { AgentContext, AgentDraft } from "./types";
import { normalizeName, normalizeText, parseNumberToken, resolveMember } from "./normalize";
import {
  buildHelp,
  buildNavigatePlan,
  buildPointPlan,
  buildQueryPlan,
  buildSchedulePlan,
  buildUnknown,
  suggestMembers,
  type RequestedPoint,
} from "./planner";

/**
 * 本地规则引擎：不依赖任何模型/网络。
 * 目标不是“像 ChatGPT”，而是在手机上稳定完成高频操作，并且永远不猜着写入。
 * 文本优先；有图片时把本机 OCR 文本一起解析。
 */

const POINT_VERBS = "加|扣|减|奖|罚|发|增加|减少|奖励|扣除|加分|扣分";

interface PointParse {
  requested: RequestedPoint[];
  note?: string;
  assumedPositive: boolean;
  matchedAny: boolean;
}

function cleanNames(raw: string): string[] {
  let s = normalizeText(raw);
  // “给我加 5 分”里的“给我”是“我”，不能整体删掉（否则会剩下一个“加”被当成姓名）
  s = s.replace(/^给(?=我(?:自己|本人)?)/, "");
  s = s
    .replace(/^(请|麻烦|帮我|帮忙|把|将|给|为|帮|然后|还有|并且|以及|同时|今天|明天|昨天)+/g, "")
    .replace(/^(这张表|这个表|表格|图片|图中|上图|截图|名单|签到表|签退表|大家|全体|所有人)+/g, "")
    .replace(/(每人|每个人|每位|各|都|均|一起)+$/g, "")
    .trim();
  s = s.replace(/^[「"'“”‘’\s]+|[」"'“”‘’\s]+$/g, "");
  return s
    .split(/[,;/|]+|和|与|跟|及/)
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/** 解析「张三加5分」「张三、李四各扣2分」「张三 +5」 */
function parsePointCommand(text: string): PointParse {
  const requested: RequestedPoint[] = [];
  let assumedPositive = false;
  const clean = normalizeText(text);

  // 1) 姓名 + 动词 + 分值（可批量；姓名里允许逗号/顿号，便于“张三、李四各加5分”）
  const verbRe = new RegExp(
    `([\\u4e00-\\u9fa5A-Za-z·\\s,;]{1,24}?)(?:每人|每个人|每位|各|都|均)?\\s*(${POINT_VERBS})\\s*([+\\-负]?(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千]+))\\s*分`,
    "g"
  );
  let m: RegExpExecArray | null;
  while ((m = verbRe.exec(clean))) {
    let point = parseNumberToken(m[3]);
    if (point == null) continue;
    // “扣/减/罚”是方向，不是正数
    if (/(扣|减|罚|扣除|减少)/.test(m[2])) point = -Math.abs(point);
    for (const name of cleanNames(m[1])) {
      if (isNoiseName(name)) continue;
      requested.push({ name, point, confidence: 0.85 });
    }
  }

  // 2) 姓名 + 正负号 + 分值（签到表/表格里常见）
  const signRe = /([\u4e00-\u9fa5A-Za-z·\s,;]{1,24}?)\s*([+\-])\s*(\d+(?:\.\d+)?)\s*(?:分)?/g;
  while ((m = signRe.exec(clean))) {
    const point = parseNumberToken(`${m[2]}${m[3]}`);
    if (point == null) continue;
    for (const name of cleanNames(m[1])) {
      if (isNoiseName(name)) continue;
      requested.push({ name, point, confidence: 0.8 });
    }
  }

  // 3) 姓名 + 数字 + 分（没写加减：默认按加分，但在 UI 里明确提示）
  // 有明确动词时不要走这个兜底，否则“这张表每人加2分”会把“这张表每人加”当姓名。
  const hasVerbPoint = new RegExp(
    `(?:${POINT_VERBS})\\s*[+\\-负]?(?:\\d+(?:\\.\\d+)?|[零〇一二两三四五六七八九十百千]+)\\s*分`
  ).test(clean);
  if (!requested.length && !hasVerbPoint) {
    const bareRe = /([\u4e00-\u9fa5A-Za-z·\s,;]{1,24}?)\s*(\d+(?:\.\d+)?)\s*分/g;
    while ((m = bareRe.exec(clean))) {
      const point = parseNumberToken(m[2]);
      if (point == null) continue;
      for (const name of cleanNames(m[1])) {
        if (isNoiseName(name)) continue;
        requested.push({ name, point, confidence: 0.65 });
        assumedPositive = true;
      }
    }
  }

  // 如果正文只写了“给张三、李四各加5分”，上面的动词正则可能把“给”留进姓名；
  // cleanNames 已去除前缀，这里再做一次去重（同名不同分保留为两条，由 planner 合并）。
  return { requested, note: extractNote(clean), assumedPositive, matchedAny: requested.length > 0 };
}

function isNoiseName(name: string): boolean {
  const n = normalizeName(name);
  if (!n) return true;
  return [
    "给",
    "为",
    "帮",
    "请",
    "麻烦",
    "把",
    "将",
    "还有",
    "并且",
    "同时",
    "然后",
    "每个",
    "每位",
    "每人",
    "各",
    "这张表",
    "这个表",
    "表格",
    "图片",
    "图中",
    "上图",
    "截图",
    "名单",
    "签到表",
    "签退表",
    "大家",
    "全体",
    "所有人",
    "每个人",
  ].includes(n);
}

function extractNote(text: string): string | undefined {
  const m = /备注[:：]?\s*([^,;。\n]{1,80})/.exec(text) ?? /说明[:：]?\s*([^,;。\n]{1,80})/.exec(text);
  return m ? m[1].trim() : undefined;
}

/** 从“我的积分/余额”等句子里抽取姓名（返回清理后的候选字符串） */
function extractMemberNameQuery(text: string): string | null {
  let s = normalizeText(text);
  if (isSelfAliasText(s)) return null;
  s = s
    .replace(/请问|帮我|帮忙|查一下|查查|查询|看看|看一下|看下|告诉我|一下/g, "")
    .replace(/的?(积分|余额|分数|多少分|总分|还有多少分|有多少分)/g, "")
    .replace(/还有|剩余|当前|现在|总共|一共/g, "")
    .replace(/[?？!。,\s]/g, "")
    .trim();
  if (!s || s.length > 20) return null;
  return s;
}

function isSelfAliasText(text: string): boolean {
  return /(^|我)(的)?(积分|余额|分数|多少分)|我还有|我有多少|我的分/.test(text);
}

/** 从 OCR 文本中解析姓名+分值；也返回识别到的姓名（无分值） */
export function parseOcrText(ocrText: string, ctx: AgentContext): {
  pairs: { name: string; point: number }[];
  names: string[];
} {
  const pairs: { name: string; point: number }[] = [];
  const names: string[] = [];
  const lines = ocrText
    .split(/\r?\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // 跳过表头/无意义行
    if (/^(序号|姓名|名字|成员|积分|分值|合计|总计|备注|签到|签退)/.test(line)) continue;

    const foundNames: string[] = [];
    for (const member of ctx.members) {
      const n = normalizeName(member.name);
      if (n.length >= 2 && normalizeName(line).includes(n)) foundNames.push(member.name);
    }
    // 同一行可能有多个姓名；按出现顺序去重
    const uniqueNames = [...new Set(foundNames)];
    if (uniqueNames.length) names.push(...uniqueNames);

    // 去掉日期/时间/序号后再取数字，避免把 2026-10-28 或 08:30 当成积分
    const numericSource = line
      .replace(/\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?/g, " ")
      .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, " ")
      .replace(/第\s*\d+\s*(?:号|名|位)?/g, " ");

    const rawNumbers = [...numericSource.matchAll(/([+\-]?)\s*(\d+(?:\.\d+)?)\s*(?:分)?/g)];
    const signedNumbers = rawNumbers
      .filter((m) => m[1] === "+" || m[1] === "-")
      .map((m) => parseNumberToken(`${m[1]}${m[2]}`))
      .filter((n): n is number => n != null && Number.isInteger(n) && Math.abs(n) <= 100000);
    const numbers = signedNumbers.length
      ? signedNumbers
      : rawNumbers
          .map((m) => parseNumberToken(`${m[1]}${m[2]}`))
          .filter((n): n is number => n != null && Number.isInteger(n) && Math.abs(n) <= 100000);
    if (!uniqueNames.length || !numbers.length) continue;

    // 单人 + 多个数字：取最像分值的一个（排除序号/日期/时长）
    if (uniqueNames.length === 1) {
      const value = numbers[numbers.length - 1];
      pairs.push({ name: uniqueNames[0], point: value });
      continue;
    }
    // 多人 + 多个数字：按顺序一一对应；数量不匹配则忽略，避免错配
    if (uniqueNames.length === numbers.length) {
      uniqueNames.forEach((name, i) => pairs.push({ name, point: numbers[i] }));
    }
  }

  return { pairs, names: [...new Set(names)] };
}

/** 文本里没有分值，但用户说“每人加 X 分”，把图片/OCR 中的姓名套上同一分值 */
function applyUniformPoint(text: string, names: string[]): RequestedPoint[] {
  if (!names.length) return [];
  const m = new RegExp(`(?:每人|每个人|各|都|均)?\\s*(?:${POINT_VERBS})\\s*([+\\-负]?(?:\\d+|${"零〇一二两三四五六七八九十百千"}+))\\s*分`).exec(
    normalizeText(text)
  );
  if (!m) return [];
  const point = parseNumberToken(m[1]);
  if (point == null) return [];
  return names.map((name) => ({ name, point, confidence: 0.75 }));
}

function parseScheduleSubmit(text: string): { title: string; targetType: "done" | "failed"; slotName?: string } | null {
  const s = normalizeText(text);
  if (!/(日程|打卡|提交|完成|失败|未完成)/.test(s)) return null;
  // 纯查询/导航不要误判
  if (/(有什么|哪些|查看|打开|列表|多少|积分)/.test(s) && !/提交|打卡|把|将/.test(s)) return null;

  let title = "";
  let m =
    /把\s*[「"'“]?(.{1,30}?)[」"'”]?\s*(?:日程)?\s*(?:提交|标记|设为|改成|申请)?\s*(?:为)?\s*(完成|失败|未完成)/.exec(s) ??
    /(?:完成|提交)\s*[「"'“]?(.{1,30}?)[」"'”]?\s*(?:日程)?\s*(?:为)?\s*(完成|失败|未完成)?/.exec(s);
  if (m) {
    title = m[1].trim();
  } else {
    m = /(.{1,30}?)(?:日程)?\s*(完成了|完成|失败了|失败|未完成)/.exec(s);
    if (m) title = m[1].trim();
  }
  if (!title) return null;
  title = title
    .replace(/^(请|麻烦|帮我|帮忙|把|将|今天|明天|昨天)+/g, "")
    .replace(/(这个|那个|日程|的)+$/g, "")
    .trim();
  if (!title || /^(我|我的|今天|明天|所有|全部)$/.test(title)) return null;

  const typeText = m?.[2] ?? s;
  const targetType: "done" | "failed" = /未完成|失败|没完成|不完成/.test(typeText) ? "failed" : "done";
  const slotMatch = /时段\s*[「"'“]?([^「」"'”，,。]{1,20})/.exec(s);
  return { title, targetType, slotName: slotMatch?.[1]?.trim() };
}

function parseNavigate(text: string): string | null {
  const s = normalizeText(text);
  const m = /(打开|进入|去|跳到|带我|看看)\s*(.+)/.exec(s);
  if (m) return m[2].trim();
  if (/怎么(发分|加分|扣分)/.test(s)) return "快速发分";
  if (/怎么(打卡|考勤)/.test(s)) return "打卡";
  return null;
}

export interface HeuristicInput {
  text: string;
  ocrText?: string | null;
  hasImages?: boolean;
}

/** 本地规则主入口：纯函数，方便单元测试 */
export function parseHeuristic(input: HeuristicInput, ctx: AgentContext): AgentDraft {
  const text = normalizeText(input.text);
  const ocrText = input.ocrText ?? "";
  const engine: AgentDraft["engine"] = "local-rules";

  // 图片 OCR 结果先解析；如果 OCR 里有明确“姓名 + 分值”，直接作为方案
  const ocr = ocrText ? parseOcrText(ocrText, ctx) : { pairs: [], names: [] };
  if (ocr.pairs.length) {
    const requested = ocr.pairs.map((p) => ({ name: p.name, point: p.point, confidence: 0.75 }));
    const result = buildPointPlan(ctx, requested, {
      instruction: text || "图片识别",
      note: extractNote(text),
      engine,
    });
    result.imageText = ocrText;
    result.visionSource = "local-ocr";
    if (result.warning) result.warning = `图片识别可能存在误差，请核对姓名和分值。${result.warning}`;
    else if (result.plan?.kind === "point.adjust") result.warning = "图片识别可能存在误差，请核对姓名和分值后再确认。";
    return result;
  }

  // 正文有积分指令
  const point = parsePointCommand(text);
  if (point.matchedAny) {
    const result = buildPointPlan(ctx, point.requested, {
      instruction: text,
      note: point.note,
      engine,
    });
    if (point.assumedPositive && result.plan?.kind === "point.adjust") {
      result.warning = `没有写明加分还是扣分，已按「加分」处理。${result.warning ?? ""}`.trim();
    }
    return result;
  }

  // 正文只有“每人加 X 分”，姓名在图片里
  if (ocr.names.length) {
    const requested = applyUniformPoint(text, ocr.names);
    if (requested.length) {
      const result = buildPointPlan(ctx, requested, {
        instruction: text,
        note: extractNote(text),
        engine,
      });
      result.imageText = ocrText;
      result.visionSource = "local-ocr";
      result.warning = `已从图片识别出 ${ocr.names.length} 位成员，请核对。`;
      return result;
    }
  }

  // 日程提交
  const schedule = parseScheduleSubmit(text);
  if (schedule) {
    const result = buildSchedulePlan(ctx, {
      title: schedule.title,
      targetType: schedule.targetType,
      slotName: schedule.slotName,
      instruction: text,
      engine,
    });
    if (ocrText) {
      result.imageText = ocrText;
      result.visionSource = "local-ocr";
    }
    return result;
  }

  // 查询
  if (/(我|我的|自己).*(积分|余额|多少分|分数)|我还有|我有多少/.test(text) || /^(我的)?(积分|余额)查询/.test(text)) {
    return buildQueryPlan(ctx, "my_points", undefined, engine);
  }
  if (/(日程|待办|安排)/.test(text) && /(我的|今天|有什么|哪些|待处理|待办|查|看)/.test(text) && !/打开|进入|去/.test(text)) {
    return buildQueryPlan(ctx, "my_schedules", undefined, engine);
  }
  if (/(积分|余额|多少分|分数)/.test(text)) {
    const name = extractMemberNameQuery(text);
    if (name) {
      const match = resolveMember(name, ctx.members);
      if (match.status === "ok" && match.member) return buildQueryPlan(ctx, "member_points", match.member, engine);
      if (match.status === "ambiguous") {
        return buildQueryPlan(ctx, "member_points", match.candidates[0].member, engine);
      }
      const suggestions = suggestMembers(name, ctx.members, 3);
      if (suggestions.length) {
        return {
          reply: `没有找到「${name}」，你是不是指：${suggestions.map((m) => m.name).join("、")}？`,
          plan: {
            kind: "clarify",
            question: `没有找到「${name}」，请选择成员：`,
            options: suggestions.map((m) => ({
              id: m.id,
              label: `${m.name}（${m.balance ?? 0} 分）`,
              value: `${m.name}有多少分`,
            })),
          },
          engine,
          confidence: 0.4,
        };
      }
    }
  }

  // 导航
  const nav = parseNavigate(text);
  if (nav) return buildNavigatePlan(ctx, nav, engine);

  // 帮助/兜底
  if (/帮助|能做什么|怎么用|功能|你会什么|使用说明/.test(text)) return buildHelp(ctx);
  if (!text && input.hasImages) {
    return {
      reply: "我看到你发了图片，但本机暂时没能从图片里识别出可执行的姓名和分值。可以补充一句文字，例如「这张表每人加 2 分」；或换一张更清晰的图片。",
      engine,
      confidence: 0.2,
      visionSource: "local-ocr",
    };
  }
  if (!text && !input.hasImages) {
    return buildHelp(ctx);
  }
  return buildUnknown(ctx, text || "（空消息）");
}
